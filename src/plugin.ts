import { Plugin } from "@opencode/plugin";
import { loadConfig, getProxyForProvider, watchConfig } from "./config.ts";
import type { ProxyConfig } from "./config.ts";
import { ProxyRouter } from "./proxy-server.ts";

const PLUGIN = "opencode-proxy";
const ROUTER_SYMBOL = Symbol.for("opencode-proxy-v2.router");
const LOCAL_ROUTE_RE = /^http:\/\/127\.0\.0\.1:\d+\/r[0-9a-z]+(?:\/|$)/;

interface SharedRouter {
  router: ProxyRouter;
  refs: number;
}

function acquireRouter(): { router: ProxyRouter; release: () => Promise<void> } {
  const g = globalThis as Record<symbol, SharedRouter | undefined>;
  let shared = g[ROUTER_SYMBOL];
  if (!shared) {
    shared = { router: new ProxyRouter(), refs: 0 };
    g[ROUTER_SYMBOL] = shared;
  }
  shared.refs++;
  const entry = shared;
  return {
    router: entry.router,
    release: async () => {
      entry.refs = Math.max(0, entry.refs - 1);
      if (entry.refs === 0) {
        if (g[ROUTER_SYMBOL] === entry) delete g[ROUTER_SYMBOL];
        await entry.router.close();
      }
    },
  };
}

export default Plugin.define({
  id: "opencode-proxy-v2",
  async setup(ctx) {
    let config: ProxyConfig | null = loadConfig();
    const { router, release } = acquireRouter();
    router.debug = config?.debug === true;
    await router.start();

    if (config?.debug) {
      console.error(
        `[${PLUGIN}] initialized for v${ctx.app.version}: providers=[${Object.keys(config.providers).join(", ")}]` +
          (config.fallback ? " + default" : ""),
      );
    }

    const stopWatch = watchConfig((next) => {
      config = next;
      router.debug = next?.debug === true;
      if (next?.debug) {
        console.error(
          `[${PLUGIN}] config reloaded: providers=[${Object.keys(next.providers).join(", ")}]` +
            (next.fallback ? " + default" : ""),
        );
      }
    });

    await ctx.session.hook("model.request", (event) => {
      if (!config) return;
      const providerID: string = event.model.providerID;
      const proxy = getProxyForProvider(config, providerID);
      if (!proxy) return;
      const originalBaseURL = event.baseURL;
      if (!originalBaseURL) {
        console.error(`[${PLUGIN}] model.request for '${providerID}' has no baseURL; cannot route through proxy`);
        return;
      }
      // Another plugin instance/hook may have already routed this request.
      if (LOCAL_ROUTE_RE.test(originalBaseURL)) return;
      try {
        const localBaseURL = router.localBaseURL(providerID, originalBaseURL, proxy);
        event.baseURL = localBaseURL;
        if (config.debug) {
          console.error(
            `[${PLUGIN}] ${providerID}: ${originalBaseURL} -> ${localBaseURL} via ${proxy.protocol}://${proxy.host}:${proxy.port}`,
          );
        }
      } catch (err) {
        console.error(`[${PLUGIN}] failed to route '${providerID}' (${originalBaseURL}):`, err);
      }
    });

    return async () => {
      stopWatch();
      await release();
    };
  },
});
