process.env.NODE_ENV = 'test';
process.env.JWT_ALGO = process.env.JWT_ALGO || 'HS256';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'ssshhh';

import path from 'path';
import * as url from 'url';
import should from 'should';
import buildBravadoHandler, { ApiDefinition } from '../lib/index.js';
import errors from '../lib/errors.js';
import { issueToken } from '../lib/jwt-helpers.js';
import controller from './testApi/resources/testApi.js';

const __dirname = url.fileURLToPath(new URL('.', import.meta.url));
const testApiPath = path.join(__dirname, 'testApi');
const validObjectId = '000000000000000000000000';

const executeHandler = async (handler, event = {}) => {
  return new Promise((resolve) => {
    let settled = false;
    let context;
    const finish = (err, result) => {
      if (!settled) {
        settled = true;
        resolve({ err, result, context });
      }
    };
    context = {
      statusCode: 200,
      succeed: (result) => finish(null, result),
      fail: (err) => finish(err, null),
      done: (err, result) => finish(err, result)
    };

    handler(event, context).catch((err) => {
      if (!context.committed) {
        try {
          context.fail(err);
        } catch {}
      }
    });
  });
};

describe('bravado-core', () => {
  let api;

  before(async () => {
    api = await ApiDefinition.build(testApiPath);
  });

  describe('ApiDefinition', () => {
    it('loads api definition, resources, definitions, and examples', () => {
      api.should.have.property('info');
      api.info.title.should.equal('Test API');
      api.should.have.property('resources');
      api.resources.should.have.property('testApi');
      api.should.have.property('definitions');
      api.definitions.should.have.property('objectId');
      api.definitions.should.have.property('testItem');
      api.should.have.property('examples');
      api.examples.should.have.property('testItem');
    });

    it('sets x-bravado-fullPath on resources and actions', () => {
      const resource = api.resources.testApi;
      resource['x-bravado-fullPath'].should.equal('/testApi');
      resource.actions.echo['x-bravado-fullPath'].should.equal('/testApi/echo');
      resource.actions.item['x-bravado-fullPath'].should.equal('/testApi/items/{id}');
    });

    it('resolves references using resolveRefs', async () => {
      const resolved = await api.resolveRefs();
      resolved.resources.testApi.actions.item.params[0].schema.should.have.property('pattern');
      resolved.resources.testApi.actions.echo.params[2].schema.should.have.property('properties');
    });
  });

  describe('Handler lifecycle', () => {
    it('executes _init on the controller', () => {
      buildBravadoHandler(api, 'testApi', 'echo', controller);
      controller.initialized.should.be.true();
    });

    it('dispatches request to controller action and succeeds with response', async () => {
      const handler = buildBravadoHandler(api, 'testApi', 'echo', controller);
      const event = {
        httpRequest: true,
        request: {
          querystring: { message: 'hello', count: 3 },
          headers: {},
          body: { name: 'Item Name', tags: ['alpha', 'beta'] }
        }
      };
      const { err, result } = await executeHandler(handler, event);
      should(err).be.null();
      result.should.deepEqual({
        echo: 'hello',
        count: 3,
        payload: { name: 'Item Name', tags: ['alpha', 'beta'] }
      });
    });

    it('supports _pre middleware and short-circuiting', async () => {
      const handler = buildBravadoHandler(api, 'testApi', 'echo', controller);
      const event = {
        httpRequest: true,
        request: {
          querystring: { message: 'short-circuit' },
          headers: {}
        }
      };
      const { err, result } = await executeHandler(handler, event);
      should(err).be.null();
      result.should.deepEqual({ pre: true });
    });

    it('catches synchronous and asynchronous exceptions in actions', async () => {
      const handler = buildBravadoHandler(api, 'testApi', 'explode', controller);
      const event = {
        httpRequest: true,
        request: { querystring: {}, headers: {} }
      };
      const { err } = await executeHandler(handler, event);
      should.exist(err);
      err.message.should.equal('Boom');
    });
  });

  describe('Parameter preparation and validation', () => {
    it('validates required parameters', async () => {
      const handler = buildBravadoHandler(api, 'testApi', 'echo', controller);
      const event = {
        httpRequest: true,
        request: {
          querystring: {},
          headers: {}
        }
      };
      const { err } = await executeHandler(handler, event);
      should.exist(err);
      err.type.should.equal('Validation');
      err.field.should.equal('message');
    });

    it('validates schema constraints such as minLength', async () => {
      const handler = buildBravadoHandler(api, 'testApi', 'echo', controller);
      const event = {
        httpRequest: true,
        request: {
          querystring: { message: 'a' },
          headers: {}
        }
      };
      const { err } = await executeHandler(handler, event);
      should.exist(err);
      err.type.should.equal('Validation');
      err.field.should.equal('message');
      err.message.should.equal('message has less length than allowed');
    });

    it('validates body schema against definitions', async () => {
      const handler = buildBravadoHandler(api, 'testApi', 'echo', controller);
      const event = {
        httpRequest: true,
        request: {
          querystring: { message: 'valid message' },
          headers: {},
          body: { tags: ['no-name-provided'] }
        }
      };
      const { err } = await executeHandler(handler, event);
      should.exist(err);
      err.type.should.equal('Validation');
      err.field.should.equal('payload.name');
    });

    it('validates path parameter with pattern format', async () => {
      const handler = buildBravadoHandler(api, 'testApi', 'item', controller);
      const event = {
        httpRequest: true,
        request: {
          path: { id: 'invalid-id' },
          querystring: {},
          headers: {}
        }
      };
      const { err } = await executeHandler(handler, event);
      should.exist(err);
      err.type.should.equal('Validation');
      err.field.should.equal('id');
    });
  });

  describe('Authentication and Authorization', () => {
    it('allows access to protected action with valid scope', async () => {
      const token = issueToken({ scope: ['write'] });
      const handler = buildBravadoHandler(api, 'testApi', 'secureAction', controller);
      const event = {
        httpRequest: true,
        request: {
          querystring: {},
          headers: {
            authorization: `Bearer ${token}`
          }
        }
      };
      const { err, result } = await executeHandler(handler, event);
      should(err).be.null();
      result.should.deepEqual({ granted: ['write'] });
    });

    it('expands authGroups in user scope', async () => {
      const token = issueToken({ scope: ['admin'] });
      const handler = buildBravadoHandler(api, 'testApi', 'secureAction', controller);
      const event = {
        httpRequest: true,
        request: {
          querystring: { access_token: token },
          headers: {}
        }
      };
      const { err, result, context } = await executeHandler(handler, event);
      should(err).be.null();
      result.should.deepEqual({ granted: ['write'] });
      context.auth.scope.should.containEql('read');
      context.auth.scope.should.containEql('write');
      context.auth.scope.should.containEql('admin');
    });

    it('rejects with Forbidden when user lacks required scope', async () => {
      const token = issueToken({ scope: ['read'] });
      const handler = buildBravadoHandler(api, 'testApi', 'secureAction', controller);
      const event = {
        httpRequest: true,
        request: {
          querystring: {},
          headers: {
            authorization: `Bearer ${token}`
          }
        }
      };
      const { err } = await executeHandler(handler, event);
      should.exist(err);
      err.type.should.equal('Forbidden');
      err.statusCode.should.equal(403);
    });

    it('rejects with Unauthorized when unauthenticated for secured action', async () => {
      const handler = buildBravadoHandler(api, 'testApi', 'secureAction', controller);
      const event = {
        httpRequest: true,
        request: {
          querystring: {},
          headers: {}
        }
      };
      const { err } = await executeHandler(handler, event);
      should.exist(err);
      err.type.should.equal('Unauthorized');
      err.statusCode.should.equal(401);
    });

    it('rejects with Unauthorized when token is invalid', async () => {
      const handler = buildBravadoHandler(api, 'testApi', 'secureAction', controller);
      const event = {
        httpRequest: true,
        request: {
          querystring: {},
          headers: {
            authorization: 'Bearer invalid.token.value'
          }
        }
      };
      const { err } = await executeHandler(handler, event);
      should.exist(err);
      err.type.should.equal('Unauthorized');
      err.statusCode.should.equal(401);
    });
  });

  describe('HATEOAS Entities and Collections', () => {
    it('serializes entity with links and actions', async () => {
      const handler = buildBravadoHandler(api, 'testApi', 'item', controller);
      const event = {
        httpRequest: true,
        request: {
          path: { id: validObjectId },
          querystring: {},
          headers: {}
        }
      };
      const { err, result } = await executeHandler(handler, event);
      should(err).be.null();
      result.should.have.property('id', validObjectId);
      result.should.have.property('name', 'Sample Item');
      result.should.have.property('_links');
      result._links.should.have.property('self');
      result._links.self.href.should.equal('/testApi');
      result._links.should.have.property('canonical');
      result.should.have.property('_actions');
      result._actions.should.have.property('echo');
    });

    it('serializes collection with items and links', async () => {
      const handler = buildBravadoHandler(api, 'testApi', 'list', controller);
      const event = {
        httpRequest: true,
        request: {
          querystring: {},
          headers: {}
        }
      };
      const { err, result } = await executeHandler(handler, event);
      should(err).be.null();
      result.should.have.property('total', 2);
      result.should.have.property('count', 2);
      result.should.have.property('_links');
      result._links.should.have.property('self');
      result.items.should.have.length(2);
      result.items[0].should.have.property('name', 'Item 1');
      result.items[0].should.have.property('_links');
    });

    it('respects _links=false and _actions=false querystring options', async () => {
      const handler = buildBravadoHandler(api, 'testApi', 'item', controller);
      const event = {
        httpRequest: true,
        request: {
          path: { id: validObjectId },
          querystring: {
            _links: 'false',
            _actions: 'false'
          },
          headers: {}
        }
      };
      const { err, result } = await executeHandler(handler, event);
      should(err).be.null();
      result.should.have.property('id', validObjectId);
      result.should.not.have.property('_links');
      result.should.not.have.property('_actions');
    });
  });

  describe('Errors', () => {
    it('creates typed errors with expected properties', () => {
      const valErr = errors.Validation({ field: 'username', validationMessage: 'is required' });
      valErr.type.should.equal('Validation');
      valErr.statusCode.should.equal(400);
      valErr.message.should.equal('username is required');

      const unauthErr = errors.Unauthorized();
      unauthErr.type.should.equal('Unauthorized');
      unauthErr.statusCode.should.equal(401);

      const forbErr = errors.Forbidden();
      forbErr.type.should.equal('Forbidden');
      forbErr.statusCode.should.equal(403);
    });
  });
});
