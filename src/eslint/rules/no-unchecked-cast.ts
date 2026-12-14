import type { Rule } from "eslint";
import ts from "typescript";
import { hasNodeType, isAstRecord, isSourceLocation } from "./ast-guards.js";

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
  if (hasNodeType(node, "Literal")) {
    return typeof node.value === "string" ? node.value : undefined;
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

function importsData(type: Record<string, unknown>): boolean {
  return (
    isAstRecord(type.source) &&
    typeof type.source.value === "string" &&
    /\.json5?$/i.test(type.source.value)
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
      return !importsData(type.exprName);
    }
    const root = rootIdentifier(type.exprName);
    return root !== undefined && isImported(root);
  }
  return (
    type.type === "TSTypeReference" &&
    hasNodeType(type.typeName, "Identifier") &&
    type.typeName.name === "const"
  );
}

const IMPORT_DECLARATION_KINDS = new Set([
  ts.SyntaxKind.ImportClause,
  ts.SyntaxKind.ImportSpecifier,
  ts.SyntaxKind.NamespaceImport,
  ts.SyntaxKind.ImportEqualsDeclaration,
]);

const UNCHECKED_FLAGS = ts.TypeFlags.Any | ts.TypeFlags.Unknown;
const NULLISH_FLAGS =
  ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void;
const MAX_DEPTH = 12;
const SIGNATURE_KINDS = [ts.SignatureKind.Call, ts.SignatureKind.Construct];

type Verdict = boolean | "pending";
type Walk = {
  checker: ts.TypeChecker;
  casts: Map<ts.Type, Map<ts.Type, Verdict>>;
  contains: Map<ts.Type, Verdict>;
};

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
  return (type.flags & ts.TypeFlags.Object) !== 0;
}

function isTypeReference(type: ts.ObjectType): type is ts.TypeReference {
  return (type.objectFlags & ts.ObjectFlags.Reference) !== 0;
}

function typeReference(type: ts.Type): ts.TypeReference | undefined {
  return isObjectType(type) && isTypeReference(type) ? type : undefined;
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

function isShapeless(checker: ts.TypeChecker, type: ts.Type): boolean {
  if ((type.flags & ts.TypeFlags.NonPrimitive) !== 0) {
    return true;
  }
  return isObjectType(type) && !hasShape(checker, type);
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
  if (depth > MAX_DEPTH || (type.flags & UNCHECKED_FLAGS) !== 0) {
    return true;
  }
  if ((type.flags & ts.TypeFlags.TypeParameter) !== 0) {
    const constraint = checker.getBaseConstraintOfType(type);
    return (
      constraint === undefined ||
      (constraint.flags & UNCHECKED_FLAGS) !== 0 ||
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
  const dataProperties = type
    .getProperties()
    .filter((property) => (property.flags & ts.SymbolFlags.Method) === 0);
  if (
    dataProperties.some((property) =>
      containsUnknown(walk, checker.getTypeOfSymbol(property), depth + 1),
    )
  ) {
    return true;
  }
  return checker
    .getIndexInfosOfType(type)
    .some((info) => containsUnknown(walk, info.type, depth + 1));
}

function mentionsTypeParameter(
  checker: ts.TypeChecker,
  type: ts.Type,
  depth: number,
): boolean {
  if ((type.flags & ts.TypeFlags.TypeParameter) !== 0) {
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
  if ((source.flags & ts.TypeFlags.TypeParameter) !== 0) {
    const constraint = checker.getBaseConstraintOfType(source);
    const unconstrained =
      constraint === undefined || (constraint.flags & UNCHECKED_FLAGS) !== 0;
    if (!unconstrained) {
      return castsUnchecked(walk, constraint, target, depth);
    }
    if (depth === 0) {
      return (target.flags & ts.TypeFlags.TypeParameter) === 0;
    }
    return !mentionsTypeParameter(checker, target, 0);
  }
  if ((target.flags & ts.TypeFlags.TypeParameter) === 0) {
    return undefined;
  }
  const constraint = checker.getBaseConstraintOfType(target);
  if (
    constraint === undefined ||
    (constraint.flags & ts.TypeFlags.Unknown) !== 0
  ) {
    return containsUnknown(walk, source, depth);
  }
  return castsUnchecked(walk, source, constraint, depth);
}

function signatureArity(signature: ts.Signature): string {
  return `${String(signature.getTypeParameters()?.length ?? 0)}/${String(signature.getParameters().length)}`;
}

function matchingOverloads(
  overloads: readonly ts.Signature[],
  expected: ts.Signature,
): readonly ts.Signature[] {
  const sameArity = overloads.filter(
    (overload) => signatureArity(overload) === signatureArity(expected),
  );
  return sameArity.length > 0 ? sameArity : overloads;
}

function parameterTypes(
  checker: ts.TypeChecker,
  signature: ts.Signature,
): ts.Type[] {
  return signature
    .getParameters()
    .map((parameter) => checker.getTypeOfSymbol(parameter));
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
  const sourceParameters = parameterTypes(checker, source);
  return parameterTypes(checker, target).some(
    (expected, index) =>
      index < sourceParameters.length &&
      (expected.flags & ts.TypeFlags.Any) === 0 &&
      castsUnchecked(walk, expected, sourceParameters[index], depth),
  );
}

function declarationOf(type: ts.Type): ts.Type | ts.Symbol | undefined {
  const reference = typeReference(type);
  if (reference !== undefined) {
    return reference.target;
  }
  return type.aliasSymbol ?? type.getSymbol();
}

function castsIntoUnion(
  walk: Walk,
  source: ts.Type,
  target: ts.UnionType,
  depth: number,
): boolean {
  const candidates = target.types.filter(
    (part) => (part.flags & NULLISH_FLAGS) === 0,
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
  const uncheckedTarget = depth === 0 ? ts.TypeFlags.Unknown : UNCHECKED_FLAGS;
  if (source === target || (target.flags & uncheckedTarget) !== 0) {
    return false;
  }
  const targets = walk.casts.get(source) ?? new Map<ts.Type, Verdict>();
  walk.casts.set(source, targets);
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
  const sourceReference = typeReference(source);
  const targetReference = typeReference(target);
  if (
    sourceReference !== undefined &&
    targetReference !== undefined &&
    sourceReference.target === targetReference.target
  ) {
    const sourceArguments = checker.getTypeArguments(sourceReference);
    return checker
      .getTypeArguments(targetReference)
      .some(
        (expected, index) =>
          index < sourceArguments.length &&
          castsUnchecked(walk, sourceArguments[index], expected, depth + 1),
      );
  }
  const memberIsUnchecked = target.getProperties().some((property) => {
    const actual = memberType(checker, source, property);
    return (
      actual !== undefined &&
      castsUnchecked(walk, actual, checker.getTypeOfSymbol(property), depth + 1)
    );
  });
  if (memberIsUnchecked) {
    return true;
  }
  return castsIndexesOrSignaturesUnchecked(walk, source, target, depth);
}

function castsIndexesOrSignaturesUnchecked(
  walk: Walk,
  source: ts.Type,
  target: ts.Type,
  depth: number,
): boolean {
  const { checker } = walk;
  const indexIsUnchecked = [ts.IndexKind.String, ts.IndexKind.Number].some(
    (kind) => {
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
      const members = source
        .getProperties()
        .filter(
          (property) =>
            kind === ts.IndexKind.String || isNumericName(property.getName()),
        );
      return members.some((property) =>
        castsUnchecked(
          walk,
          checker.getTypeOfSymbol(property),
          expected,
          depth + 1,
        ),
      );
    },
  );
  if (indexIsUnchecked) {
    return true;
  }
  return SIGNATURE_KINDS.some((kind) => {
    const overloads = checker.getSignaturesOfType(source, kind);
    return checker
      .getSignaturesOfType(target, kind)
      .some((expected) =>
        matchingOverloads(overloads, expected).some((overload) =>
          signatureCastsUnchecked(walk, overload, expected, depth + 1),
        ),
      );
  });
}

function castsUncheckedOnce(
  walk: Walk,
  source: ts.Type,
  target: ts.Type,
  depth: number,
): boolean {
  const { checker } = walk;
  if ((source.flags & UNCHECKED_FLAGS) !== 0) {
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
  const typeParameterVerdict = castsThroughTypeParameter(
    walk,
    source,
    target,
    depth,
  );
  if (typeParameterVerdict !== undefined) {
    return typeParameterVerdict;
  }
  if (
    isShapeless(checker, source) &&
    (target.flags & ts.TypeFlags.NonPrimitive) === 0 &&
    hasShape(checker, target)
  ) {
    return true;
  }
  const comparable = ts.TypeFlags.Object | ts.TypeFlags.Intersection;
  if (
    (source.flags & comparable) === 0 ||
    (target.flags & ts.TypeFlags.Object) === 0
  ) {
    return false;
  }
  return castsObjectMembersUnchecked(walk, source, target, depth);
}

function isModuleRequire(expression: unknown, loaders: Loaders): boolean {
  if (
    !hasNodeType(expression, "CallExpression") ||
    !hasNodeType(expression.callee, "Identifier") ||
    !Array.isArray(expression.arguments) ||
    !loaders.isRequire(expression.callee)
  ) {
    return false;
  }
  return loadsCode(expression.arguments.at(0));
}

function declaredByNode(declaration: ts.Declaration): boolean {
  return /[\\/]@types[\\/]node[\\/]/.test(declaration.getSourceFile().fileName);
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
        declarationsOf(esTreeNodeToTSNodeMap.get(name)).some((declaration) => {
          if (declaredByNode(declaration)) {
            return true;
          }
          if (
            !ts.isVariableDeclaration(declaration) ||
            declaration.initializer === undefined
          ) {
            return false;
          }
          const { initializer } = declaration;
          return (
            ts.isCallExpression(initializer) &&
            isCreateRequireNode(initializer.expression)
          );
        }),
    };
    const isImported: IsImported = (name) => {
      const tsNode = esTreeNodeToTSNodeMap.get(name);
      if (tsNode === undefined) {
        return false;
      }
      const symbol = checker.getSymbolAtLocation(tsNode);
      return (
        symbol?.declarations?.some((declaration) =>
          IMPORT_DECLARATION_KINDS.has(declaration.kind),
        ) ?? false
      );
    };

    function check(node: unknown): void {
      if (
        !isCastNode(node) ||
        !isSourceLocation(node.loc) ||
        keepsTypeUnknownOrDeclared(
          node.typeAnnotation,
          node.expression,
          isImported,
          loaders,
        ) ||
        isModuleRequire(node.expression, loaders)
      ) {
        return;
      }
      const exprTsNode = esTreeNodeToTSNodeMap.get(node.expression);
      const castTsNode = esTreeNodeToTSNodeMap.get(node);
      if (exprTsNode === undefined || castTsNode === undefined) {
        return;
      }
      const source = checker.getTypeAtLocation(exprTsNode);
      const target = checker.getTypeAtLocation(castTsNode);
      if (
        castsUnchecked(
          { checker, casts: new Map(), contains: new Map() },
          source,
          target,
          0,
        )
      ) {
        context.report({ loc: node.loc, messageId: "unchecked" });
      }
    }

    return { TSAsExpression: check, TSTypeAssertion: check };
  },
};
