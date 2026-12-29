import { pathToFileURL } from 'node:url';

// Jest runs the transformed modules as CommonJS. Preserve the source file URL.
function importMetaUrl({ types }) {
  return {
    visitor: {
      MemberExpression(path, state) {
        const { object, property, computed } = path.node;
        if (!computed && types.isMetaProperty(object) && object.meta.name === 'import'
            && types.isIdentifier(property, { name: 'url' })) {
          path.replaceWith(types.stringLiteral(pathToFileURL(state.filename).href));
        }
      },
    },
  };
}

export default {
  env: { test: { plugins: [importMetaUrl] } },
  presets: [
    ['@babel/preset-env', {
      targets: {
        node: 'current',
      },
    }],
  ],
  plugins: ['@babel/plugin-transform-modules-commonjs'],
}; 