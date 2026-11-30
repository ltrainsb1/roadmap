import { ESLintUtils } from '@typescript-eslint/utils';

const createRule = ESLintUtils.RuleCreator(
  (name) => `https://github.com/roadmap/tools/eslint-rules/${name}`,
);

/** True when the type is the `Db` class declared in the mongodb package. */
function isMongoDb(type) {
  const symbol = type.getSymbol() ?? type.aliasSymbol;
  if (symbol?.getName() !== 'Db') return false;
  return (symbol.getDeclarations() ?? []).some((d) =>
    /[\\/]node_modules[\\/]mongodb[\\/]/.test(d.getSourceFile().fileName),
  );
}

export default createRule({
  name: 'no-raw-db',
  meta: {
    type: 'problem',
    docs: { description: 'Forbid collection() on the raw MongoDB Db outside apps/api/src/db.' },
    messages: {
      rawDb: 'Use scoped(db, tenantId) or unscoped(db) from apps/api/src/db, not the raw Db.',
    },
    schema: [],
  },
  defaultOptions: [],
  create(context) {
    const services = ESLintUtils.getParserServices(context);
    const checker = services.program.getTypeChecker();
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type !== 'MemberExpression') return;
        const name = callee.computed
          ? callee.property.type === 'Literal' && callee.property.value
          : callee.property.name;
        if (name !== 'collection') return;
        const type = checker.getTypeAtLocation(services.esTreeNodeToTSNodeMap.get(callee.object));
        if (isMongoDb(type)) context.report({ node, messageId: 'rawDb' });
      },
    };
  },
});
