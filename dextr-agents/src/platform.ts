import { Observability, MastraStorageExporter, MastraPlatformExporter, SensitiveDataFilter } from '@mastra/observability';

// Mastra Platform wiring shared by Danny and DOSS (project: projects.mastra.ai, MASTRA_PROJECT_ID).

/**
 * A model straight from its provider with the provider's own key (anthropic/... uses ANTHROPIC_API_KEY), never
 * through a gateway: direct calls get Anthropic's prompt caching. A resolver, so it can depend on per-request config.
 */
export function model(id: `${string}/${string}` | (() => `${string}/${string}`)) {
  return (): `${string}/${string}` => (typeof id === 'function' ? id() : id);
}

/** Traces to local storage (Studio) and to the Mastra Platform project when MASTRA_PLATFORM_ACCESS_TOKEN is set. */
export function observability(serviceName: string) {
  return new Observability({
    configs: {
      default: {
        serviceName,
        exporters: [new MastraStorageExporter(), new MastraPlatformExporter({ projectId: process.env.MASTRA_PROJECT_ID })],
        spanOutputProcessors: [new SensitiveDataFilter()],
      },
    },
  });
}
