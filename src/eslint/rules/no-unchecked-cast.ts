import type { Rule } from "eslint";
import ts from "typescript";
import {
  hasNodeType,
  identifierName,
  isAstRecord,
  isSourceLocation,
  stringLiteralValue,
} from "./ast-guards.js";

type TypeServices = {
  program: ts.Program;
  esTreeNodeToTSNodeMap: { get(node: unknown): ts.Node | undefined };
};

function hasTypeServices(value: unknown): value is TypeServices {
  return (
    isAstRecord(value) &&
    isAstRecord(value.program) &&
    typeof value.program.getTypeChecker === "function" &&
    isAstRecord(value.esTreeNodeToTSNodeMap) &&
    typeof value.esTreeNodeToTSNodeMap.get === "function"
  );
}

function isCastNode(node: unknown): node is Record<string, unknown> {
  return (
    isAstRecord(node) &&
    (node.type === "TSAsExpression" || node.type === "TSTypeAssertion")
  );
}

type IsImported = (name: unknown) => boolean;
type Loaders = {
  isRequire: (name: unknown) => boolean;
  isCreateRequire: (name: unknown) => boolean;
};

function rootIdentifier(name: unknown): Record<string, unknown> | undefined {
  if (hasNodeType(name, "Identifier")) {
    return name;
  }
  if (hasNodeType(name, "TSQualifiedName")) {
    return rootIdentifier(name.left);
  }
  return undefined;
}

function lastLiteralPath(node: unknown): string | undefined {
  const literal = stringLiteralValue(node);
  if (literal !== undefined) {
    return literal;
  }
  if (hasNodeType(node, "CallExpression") && Array.isArray(node.arguments)) {
    return lastLiteralPath(node.arguments.at(-1));
  }
  return undefined;
}

function loadsCode(specifier: unknown): boolean {
  const loaded = lastLiteralPath(specifier);
  if (loaded === undefined) {
    return false;
  }
  if (/\.[cm]?js$|\.node$/i.test(loaded)) {
    return true;
  }
  return (
    hasNodeType(specifier, "Literal") &&
    /^(@[^/\\:]+\/)?[^@./\\:][^/\\:]*$/.test(loaded) &&
    !/\.json5?$/i.test(loaded)
  );
}

function isLoaderCallee(callee: unknown, loaders: Loaders): boolean {
  if (hasNodeType(callee, "Identifier")) {
    return loaders.isRequire(callee);
  }
  return (
    hasNodeType(callee, "CallExpression") &&
    hasNodeType(callee.callee, "Identifier") &&
    loaders.isCreateRequire(callee.callee)
  );
}

function isModuleLoad(expression: unknown, loaders: Loaders): boolean {
  let loaded = expression;
  if (hasNodeType(expression, "AwaitExpression")) {
    loaded = expression.argument;
  }
  if (hasNodeType(loaded, "ImportExpression")) {
    return loadsCode(loaded.source);
  }
  return (
    hasNodeType(loaded, "CallExpression") &&
    Array.isArray(loaded.arguments) &&
    isLoaderCallee(loaded.callee, loaders) &&
    loadsCode(loaded.arguments.at(0))
  );
}

function keepsTypeUnknownOrDeclared(
  type: unknown,
  source: unknown,
  isImported: IsImported,
  loaders: Loaders,
): boolean {
  if (!isAstRecord(type)) {
    return false;
  }
  if (type.type === "TSUnknownKeyword") {
    return true;
  }
  if (type.type === "TSTypeQuery") {
    if (!isModuleLoad(source, loaders)) {
      return false;
    }
    if (hasNodeType(type.exprName, "TSImportType")) {
      return !(
        isAstRecord(type.exprName.source) &&
        typeof type.exprName.source.value === "string" &&
        /\.json5?$/i.test(type.exprName.source.value)
      );
    }
    const root = rootIdentifier(type.exprName);
    return root !== undefined && isImported(root);
  }
  return (
    type.type === "TSTypeReference" && identifierName(type.typeName) === "const"
  );
}

const IMPORT_DECLARATION_KINDS = new Set([
  ts.SyntaxKind.ImportClause,
  ts.SyntaxKind.ImportSpecifier,
  ts.SyntaxKind.NamespaceImport,
  ts.SyntaxKind.ImportEqualsDeclaration,
]);

const TF = ts.TypeFlags;
const UNCHECKED_FLAGS = TF.Any | TF.Unknown;
const NULLISH_FLAGS = TF.Null | TF.Undefined | TF.Void;
const MAX_DEPTH = 12;
const SIGNATURE_KINDS = [ts.SignatureKind.Call, ts.SignatureKind.Construct];
const INDEX_KINDS = [ts.IndexKind.String, ts.IndexKind.Number];

type Verdict = boolean | "pending";
type Walk = {
  checker: ts.TypeChecker;
  casts: Map<ts.Type, Map<ts.Type, Verdict>>;
  contains: Map<ts.Type, Verdict>;
};

function hasFlag(type: ts.Type, flag: ts.TypeFlags): boolean {
  return (type.flags & flag) !== 0;
}

function remembered(
  verdicts: Map<ts.Type, Verdict>,
  key: ts.Type,
  compute: () => boolean,
): boolean {
  const known = verdicts.get(key);
  if (known !== undefined) {
    return known === true;
  }
  verdicts.set(key, "pending");
  const verdict = compute();
  verdicts.set(key, verdict);
  return verdict;
}

function isObjectType(type: ts.Type): type is ts.ObjectType {
  return hasFlag(type, TF.Object);
}

function isTypeReference(type: ts.Type): type is ts.TypeReference {
  return (
    isObjectType(type) && (type.objectFlags & ts.ObjectFlags.Reference) !== 0
  );
}

function typeReference(type: ts.Type): ts.TypeReference | undefined {
  return isTypeReference(type) ? type : undefined;
}

function isNumericName(name: string): boolean {
  return name !== "" && String(Number(name)) === name;
}

function memberType(
  checker: ts.TypeChecker,
  type: ts.Type,
  property: ts.Symbol,
): ts.Type | undefined {
  const match = type
    .getProperties()
    .find((candidate) => candidate.escapedName === property.escapedName);
  if (match !== undefined) {
    return checker.getTypeOfSymbol(match);
  }
  if (isNumericName(property.getName())) {
    const numeric = checker.getIndexInfoOfType(type, ts.IndexKind.Number)?.type;
    if (numeric !== undefined) {
      return numeric;
    }
  }
  return checker.getIndexInfoOfType(type, ts.IndexKind.String)?.type;
}

function hasShape(checker: ts.TypeChecker, type: ts.Type): boolean {
  return (
    type.getProperties().length > 0 ||
    checker.getIndexInfosOfType(type).length > 0 ||
    SIGNATURE_KINDS.some(
      (kind) => checker.getSignaturesOfType(type, kind).length > 0,
    )
  );
}

function containsUnknown(walk: Walk, type: ts.Type, depth: number): boolean {
  return remembered(walk.contains, type, () =>
    containsUnknownOnce(walk, type, depth),
  );
}

function containsUnknownOnce(
  walk: Walk,
  type: ts.Type,
  depth: number,
): boolean {
  const { checker } = walk;
  if (depth > MAX_DEPTH || hasFlag(type, UNCHECKED_FLAGS)) {
    return true;
  }
  if (hasFlag(type, TF.TypeParameter)) {
    const constraint = checker.getBaseConstraintOfType(type);
    return (
      constraint === undefined ||
      hasFlag(constraint, UNCHECKED_FLAGS) ||
      containsUnknown(walk, constraint, depth + 1)
    );
  }
  if (type.isUnionOrIntersection()) {
    return type.types.some((part) => containsUnknown(walk, part, depth));
  }
  if (!isObjectType(type)) {
    return false;
  }
  const reference = typeReference(type);
  if (
    reference !== undefined &&
    checker
      .getTypeArguments(reference)
      .some((argument) => containsUnknown(walk, argument, depth + 1))
  ) {
    return true;
  }
  const hasUnknownProp = type
    .getProperties()
    .some(
      (property) =>
        (property.flags & ts.SymbolFlags.Method) === 0 &&
        containsUnknown(walk, checker.getTypeOfSymbol(property), depth + 1),
    );
  return (
    hasUnknownProp ||
    checker
      .getIndexInfosOfType(type)
      .some((info) => containsUnknown(walk, info.type, depth + 1))
  );
}

function mentionsTypeParameter(
  checker: ts.TypeChecker,
  type: ts.Type,
  depth: number,
): boolean {
  if (hasFlag(type, TF.TypeParameter)) {
    return true;
  }
  if (depth > 3) {
    return false;
  }
  if (type.isUnionOrIntersection()) {
    return type.types.some((part) =>
      mentionsTypeParameter(checker, part, depth + 1),
    );
  }
  const reference = typeReference(type);
  return (
    reference !== undefined &&
    checker
      .getTypeArguments(reference)
      .some((argument) => mentionsTypeParameter(checker, argument, depth + 1))
  );
}

function castsThroughTypeParameter(
  walk: Walk,
  source: ts.Type,
  target: ts.Type,
  depth: number,
): boolean | undefined {
  const { checker } = walk;
  if (hasFlag(source, TF.TypeParameter)) {
    const constraint = checker.getBaseConstraintOfType(source);
    if (constraint !== undefined && !hasFlag(constraint, UNCHECKED_FLAGS)) {
      return castsUnchecked(walk, constraint, target, depth);
    }
    if (depth === 0) {
      return !hasFlag(target, TF.TypeParameter);
    }
    return !mentionsTypeParameter(checker, target, 0);
  }
  if (!hasFlag(target, TF.TypeParameter)) {
    return undefined;
  }
  const constraint = checker.getBaseConstraintOfType(target);
  if (constraint === undefined || hasFlag(constraint, TF.Unknown)) {
    return containsUnknown(walk, source, depth);
  }
  return castsUnchecked(walk, source, constraint, depth);
}

function matchingOverloads(
  overloads: readonly ts.Signature[],
  expected: ts.Signature,
): readonly ts.Signature[] {
  const arity = (sig: ts.Signature): string =>
    `${String(sig.getTypeParameters()?.length ?? 0)}/${String(sig.getParameters().length)}`;
  const targetArity = arity(expected);
  const sameArity = overloads.filter(
    (overload) => arity(overload) === targetArity,
  );
  return sameArity.length > 0 ? sameArity : overloads;
}

function signatureCastsUnchecked(
  walk: Walk,
  source: ts.Signature,
  target: ts.Signature,
  depth: number,
): boolean {
  const { checker } = walk;
  if (
    castsUnchecked(
      walk,
      checker.getReturnTypeOfSignature(source),
      checker.getReturnTypeOfSignature(target),
      depth,
    )
  ) {
    return true;
  }
  const sourceParams = source.getParameters();
  return target.getParameters().some((param, index) => {
    if (index >= sourceParams.length) {
      return false;
    }
    const expected = checker.getTypeOfSymbol(param);
    return (
      !hasFlag(expected, TF.Any) &&
      castsUnchecked(
        walk,
        expected,
        checker.getTypeOfSymbol(sourceParams[index]),
        depth,
      )
    );
  });
}

function declarationOf(type: ts.Type): ts.Type | ts.Symbol | undefined {
  return typeReference(type)?.target ?? type.aliasSymbol ?? type.getSymbol();
}

function castsIntoUnion(
  walk: Walk,
  source: ts.Type,
  target: ts.UnionType,
  depth: number,
): boolean {
  const candidates = target.types.filter(
    (part) => !hasFlag(part, NULLISH_FLAGS),
  );
  const declaration = declarationOf(source);
  let matching: ts.Type[] = [];
  if (declaration !== undefined) {
    matching = candidates.filter((part) => declarationOf(part) === declaration);
  }
  const compared = matching.length > 0 ? matching : candidates;
  return (
    compared.length > 0 &&
    compared.every((part) => castsUnchecked(walk, source, part, depth))
  );
}

function castsUnchecked(
  walk: Walk,
  source: ts.Type,
  target: ts.Type,
  depth: number,
): boolean {
  const uncheckedTarget = depth === 0 ? TF.Unknown : UNCHECKED_FLAGS;
  if (source === target || hasFlag(target, uncheckedTarget)) {
    return false;
  }
  let targets = walk.casts.get(source);
  if (targets === undefined) {
    targets = new Map();
    walk.casts.set(source, targets);
  }
  return remembered(
    targets,
    target,
    () => depth > MAX_DEPTH || castsUncheckedOnce(walk, source, target, depth),
  );
}

function castsObjectMembersUnchecked(
  walk: Walk,
  source: ts.Type,
  target: ts.Type,
  depth: number,
): boolean {
  const { checker } = walk;
  const sourceRef = typeReference(source);
  const targetRef = typeReference(target);
  if (
    sourceRef !== undefined &&
    targetRef !== undefined &&
    sourceRef.target === targetRef.target
  ) {
    const sourceArgs = checker.getTypeArguments(sourceRef);
    return checker
      .getTypeArguments(targetRef)
      .some(
        (expected, index) =>
          index < sourceArgs.length &&
          castsUnchecked(walk, sourceArgs[index], expected, depth + 1),
      );
  }
  const memberIsUnchecked = target.getProperties().some((property) => {
    const actual = memberType(checker, source, property);
    return (
      actual !== undefined &&
      castsUnchecked(walk, actual, checker.getTypeOfSymbol(property), depth + 1)
    );
  });
  return (
    memberIsUnchecked ||
    castsIndexesOrSignaturesUnchecked(walk, source, target, depth)
  );
}

function castsIndexesOrSignaturesUnchecked(
  walk: Walk,
  source: ts.Type,
  target: ts.Type,
  depth: number,
): boolean {
  const { checker } = walk;
  const indexIsUnchecked = INDEX_KINDS.some((kind) => {
    const expected = checker.getIndexInfoOfType(target, kind)?.type;
    if (expected === undefined) {
      return false;
    }
    const actual =
      checker.getIndexInfoOfType(source, kind)?.type ??
      checker.getIndexInfoOfType(source, ts.IndexKind.String)?.type;
    if (
      actual !== undefined &&
      castsUnchecked(walk, actual, expected, depth + 1)
    ) {
      return true;
    }
    return source
      .getProperties()
      .some(
        (property) =>
          (kind === ts.IndexKind.String || isNumericName(property.getName())) &&
          castsUnchecked(
            walk,
            checker.getTypeOfSymbol(property),
            expected,
            depth + 1,
          ),
      );
  });
  return (
    indexIsUnchecked ||
    SIGNATURE_KINDS.some((kind) => {
      const overloads = checker.getSignaturesOfType(source, kind);
      return checker
        .getSignaturesOfType(target, kind)
        .some((expected) =>
          matchingOverloads(overloads, expected).some((overload) =>
            signatureCastsUnchecked(walk, overload, expected, depth + 1),
          ),
        );
    })
  );
}

function castsUncheckedOnce(
  walk: Walk,
  source: ts.Type,
  target: ts.Type,
  depth: number,
): boolean {
  const { checker } = walk;
  if (hasFlag(source, UNCHECKED_FLAGS)) {
    return true;
  }
  if (source.isUnion()) {
    return source.types.some((part) =>
      castsUnchecked(walk, part, target, depth),
    );
  }
  if (target.isIntersection()) {
    return target.types.some((part) =>
      castsUnchecked(walk, source, part, depth),
    );
  }
  if (target.isUnion()) {
    return castsIntoUnion(walk, source, target, depth);
  }
  const typeParamVerdict = castsThroughTypeParameter(
    walk,
    source,
    target,
    depth,
  );
  if (typeParamVerdict !== undefined) {
    return typeParamVerdict;
  }
  const isShapeless =
    hasFlag(source, TF.NonPrimitive) ||
    (isObjectType(source) && !hasShape(checker, source));
  if (
    isShapeless &&
    !hasFlag(target, TF.NonPrimitive) &&
    hasShape(checker, target)
  ) {
    return true;
  }
  if (
    !hasFlag(source, TF.Object | TF.Intersection) ||
    !hasFlag(target, TF.Object)
  ) {
    return false;
  }
  return castsObjectMembersUnchecked(walk, source, target, depth);
}

function importedFromNodeModule(declaration: ts.Declaration): boolean {
  if (!ts.isImportSpecifier(declaration)) {
    return false;
  }
  const specifier = declaration.parent.parent.parent.moduleSpecifier;
  return (
    ts.isStringLiteral(specifier) &&
    (specifier.text === "module" || specifier.text === "node:module")
  );
}

/**
 * Type-aware ESLint rule disallowing casts from any, unknown, object, or {}
 * into structured types without narrowing via type guards or Zod schemas.
 */
export const noUncheckedCastRule: Rule.RuleModule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow casting an any or unknown value instead of narrowing it",
    },
    messages: {
      unchecked:
        "This cast gives an any or unknown value a real type without checking it. Narrow it with a type guard (for example @bitsentry/plugin-sdk/parsers or a Zod schema) instead.",
    },
    schema: [],
  },
  create(context) {
    const services: unknown = context.sourceCode.parserServices;
    if (!hasTypeServices(services)) {
      throw new Error(
        "local/no-unchecked-cast needs type information: lint this file with a TypeScript project",
      );
    }
    const { program, esTreeNodeToTSNodeMap } = services;
    const checker = program.getTypeChecker();

    const declarationsOf = (
      tsNode: ts.Node | undefined,
    ): readonly ts.Declaration[] => {
      if (tsNode === undefined) {
        return [];
      }
      return checker.getSymbolAtLocation(tsNode)?.declarations ?? [];
    };
    const isCreateRequireNode = (tsNode: ts.Node | undefined): boolean =>
      declarationsOf(tsNode).some(importedFromNodeModule);
    const loaders: Loaders = {
      isCreateRequire: (name) =>
        isCreateRequireNode(esTreeNodeToTSNodeMap.get(name)),
      isRequire: (name) =>
        declarationsOf(esTreeNodeToTSNodeMap.get(name)).some(
          (declaration) =>
            /[\\/]@types[\\/]node[\\/]/.test(
              declaration.getSourceFile().fileName,
            ) ||
            (ts.isVariableDeclaration(declaration) &&
              declaration.initializer !== undefined &&
              ts.isCallExpression(declaration.initializer) &&
              isCreateRequireNode(declaration.initializer.expression)),
        ),
    };
    const isImported: IsImported = (name) =>
      declarationsOf(esTreeNodeToTSNodeMap.get(name)).some((declaration) =>
        IMPORT_DECLARATION_KINDS.has(declaration.kind),
      );

    function check(node: unknown): void {
      const isRequireCall =
        isCastNode(node) &&
        hasNodeType(node.expression, "CallExpression") &&
        hasNodeType(node.expression.callee, "Identifier") &&
        isModuleLoad(node.expression, loaders);
      if (
        !isCastNode(node) ||
        !isSourceLocation(node.loc) ||
        isRequireCall ||
        keepsTypeUnknownOrDeclared(
          node.typeAnnotation,
          node.expression,
          isImported,
          loaders,
        )
      ) {
        return;
      }
      const exprTsNode = esTreeNodeToTSNodeMap.get(node.expression);
      const castTsNode = esTreeNodeToTSNodeMap.get(node);
      if (exprTsNode === undefined || castTsNode === undefined) {
        return;
      }
      if (
        castsUnchecked(
          { checker, casts: new Map(), contains: new Map() },
          checker.getTypeAtLocation(exprTsNode),
          checker.getTypeAtLocation(castTsNode),
          0,
        )
      ) {
        context.report({ loc: node.loc, messageId: "unchecked" });
      }
    }

    return { TSAsExpression: check, TSTypeAssertion: check };
  },
};
