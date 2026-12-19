import { registerVoiceRoutes } from './routes/voice.js';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyBaseLogger, type FastifyServerOptions } from 'fastify';
import {
  createJsonSchemaTransform,
  createJsonSchemaTransformObject,
  serializerCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { Container } from './container.js';
import { openApiRegistry } from './openapi-registry.js';
import { registerAuth } from './plugins/auth.js';
import { registerErrorHandler } from './plugins/errors.js';
import { requestValidatorCompiler } from './plugins/request-validation.js';
import { registerStatic } from './plugins/static.js';
import { registerLoopRoutes } from './routes/loops.js';
import { registerTemplateRoutes } from './routes/templates.js';
import { registerRunRoutes } from './routes/runs.js';
import { registerDeletionEligibilityRoutes } from './routes/deletion-eligibility.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { registerClassifierRoutes } from './routes/classifiers.js';
import { registerSystemRoutes } from './routes/system.js';
import { registerTriggerRoutes } from './routes/triggers.js';
import { API_VERSION, type ApiInstance } from './types.js';
import { registerRunDiagnosticRoutes } from './routes/run-diagnostics.js';
import { registerChatRoutes } from './routes/chat.js';
import { registerOllamaRoutes } from './routes/ollama.js';

export interface BuildAppOptions {
  /** Private physical root from successful Windows log admission. */
  windowsLauncherRoot?: string;
  /** Fastify logger option; a pino instance for production, `false` in tests. */
  logger?: FastifyServerOptions['logger'] | FastifyBaseLogger;
  /** Handler for errors on a connection before a request exists; Fastify's default if omitted. */
  clientErrorHandler?: FastifyServerOptions['clientErrorHandler'];
}

export async function buildApp(
  container: Container,
  options: BuildAppOptions = {},
): Promise<ApiInstance> {
  const loggerOption = options.logger;
  const base = Fastify({
    ...(loggerOption === undefined ||
    typeof loggerOption === 'boolean' ||
    (typeof loggerOption === 'object' && !('child' in loggerOption))
      ? { logger: loggerOption ?? false }
      : { loggerInstance: loggerOption }),
    ...(options.clientErrorHandler ? { clientErrorHandler: options.clientErrorHandler } : {}),
    bodyLimit: 8 * 1024 * 1024,
    trustProxy: false,
  });
  base.setValidatorCompiler(requestValidatorCompiler);
  base.setSerializerCompiler(serializerCompiler);
  const app = base.withTypeProvider<ZodTypeProvider>();

  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'GraphGoblin API',
        version: API_VERSION,
        description:
          'Design, run, and observe agent loops. Commands are REST; run state is a snapshot plus an event stream.',
      },
      components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } } },
      security: [{ bearerAuth: [] }],
      tags: [
        { name: 'templates', description: 'Packaged workflow templates and instances' },
        { name: 'loops', description: 'Loop definitions, drafts, versions' },
        { name: 'runs', description: 'Starting, observing, and controlling runs' },
        { name: 'chat', description: 'Native workflow chat, isolated devices, and enrollment' },
        { name: 'settings', description: 'Owner settings and the model catalog' },
        { name: 'secrets', description: 'Named secrets (values are never returned)' },
        { name: 'api-keys', description: 'Keys for other applications and the MCP server' },
        { name: 'events', description: 'Inbound Events and the event triggers they start' },
        {
          name: 'triggers',
          description: 'Schedules, webhook endpoints, and the public /hooks receiver',
        },
        { name: 'system', description: 'Health, version, harness preflight' },
      ],
    },
    transform: createJsonSchemaTransform({ schemaRegistry: openApiRegistry }),
    transformObject: createJsonSchemaTransformObject({ schemaRegistry: openApiRegistry }),
  });
  if (container.config.swaggerUi) {
    await app.register(swaggerUi, { routePrefix: '/docs' });
  }
  app.get('/openapi.json', { schema: { hide: true } }, () => app.swagger());

  registerErrorHandler(app);
  registerAuth(app, container);
  registerChatRoutes(app, container);
  registerVoiceRoutes(app, container);
  registerOllamaRoutes(app, container);
  registerSystemRoutes(app, container, options.windowsLauncherRoot);
  registerLoopRoutes(app, container);
  registerRunRoutes(app, container);
  registerDeletionEligibilityRoutes(app, container);
  registerRunDiagnosticRoutes(app, container);
  registerTemplateRoutes(app, container);
  registerSettingsRoutes(app, container);
  registerClassifierRoutes(app, container);
  registerTriggerRoutes(app, container);
  await registerStatic(app, container.config.webDist, container.config.goblinDist);
  app.addHook('onListen', (done) => {
    container.historyCleanup.afterListen();
    done();
  });

  return app;
}
