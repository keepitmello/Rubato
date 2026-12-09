import { createGateway } from './gateway.mjs';

export default {
  fetch(request, env) {
    return createGateway(env)(request);
  },
};
