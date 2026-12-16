let initialized = false;

export default {
  get initialized() {
    return initialized;
  },
  _init: function() {
    initialized = true;
  },
  _pre: async function(params, context) {
    if (params.message === 'short-circuit') {
      return context.succeed({ pre: true });
    }
  },
  echo: function(params, context) {
    return context.succeed({
      echo: params.message,
      count: params.count,
      payload: params.payload
    });
  },
  secureAction: function(params, context) {
    return context.succeed({
      granted: context.auth.grantedScope
    });
  },
  item: function(params, context) {
    const item = context.entity('testApi', { id: params.id, name: 'Sample Item' });
    return context.succeed(item);
  },
  list: function(params, context) {
    const collection = context.collection('testApi', 'testApi', { total: 2 });
    collection.addAll([
      { id: '111111111111111111111111', name: 'Item 1' },
      { id: '222222222222222222222222', name: 'Item 2' }
    ]);
    return context.succeed(collection);
  },
  explode: function() {
    throw new Error('Boom');
  }
};
