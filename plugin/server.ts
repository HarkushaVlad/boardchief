// The OpenCode v2 server plugin for BoardChief. Uses no external packages: OpenCode's Plugin.define
// returns a plain { id, setup } object, so the plugin runs on Node built-ins alone.
// In a project with .boardchief/project.json it:
//   - injects board orientation into the session's system instructions;
//   - tells an ongoing session what the owner answered on the board since its last prompt;
//   - uploads the project's conversations in the background after prompts, tool calls and turns.
// In any other folder it does nothing.
import { findProject } from "./connection.ts";
import { orientation, ownerNews } from "./context.ts";
import { syncInBackground } from "./sync.ts";

interface Registration {
  dispose?(): Promise<void> | void;
}

interface SessionInfo {
  parentID?: string | null;
  parent_id?: string | null;
}

interface OpenCodeContext {
  location?: { directory?: string };
  session?: {
    get?(input: { sessionID: string }): Promise<SessionInfo | null | undefined>;
    hook?(
      name: string,
      callback: (event: { sessionID: string; system?: Array<{ type: string; text: string }> }) => Promise<void> | void,
    ): Promise<Registration | void> | Registration | void;
  };
  tool?: {
    hook?(name: string, callback: () => Promise<void> | void): Promise<Registration | void> | Registration | void;
  };
  event?: {
    subscribe?(options: { types?: readonly string[]; signal?: AbortSignal }): AsyncIterable<{ type: string }>;
  };
}

const SYNC_EVENTS = [
  "session.step.ended",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
] as const;

export default {
  id: "boardchief",
  async setup(ctx: OpenCodeContext) {
    const cwd = ctx.location?.directory;
    const project = cwd ? findProject(cwd) : null;
    if (!cwd || !project) return;

    const registrations: Registration[] = [];
    const children = new Map<string, boolean>();
    const orientations = new Map<string, string>();
    const turnNews = new Map<string, string>();

    const isChild = async (sessionId: string): Promise<boolean> => {
      const cached = children.get(sessionId);
      if (cached !== undefined) return cached;
      try {
        const info = await ctx.session?.get?.({ sessionID: sessionId });
        const child = Boolean(info?.parentID || info?.parent_id);
        children.set(sessionId, child);
        return child;
      } catch {
        return false;
      }
    };

    const sync = () => {
      try {
        syncInBackground(project.dir);
      } catch {
        // Never hold OpenCode up if background sync cannot spawn.
      }
    };

    sync();

    const register = async (maybe: Promise<Registration | void> | Registration | void) => {
      const registration = await maybe;
      if (registration) registrations.push(registration);
    };

    if (ctx.session?.hook) {
      await register(ctx.session.hook("prompt", async (event) => {
        sync();
        if (await isChild(event.sessionID)) return;
        if (!orientations.has(event.sessionID)) {
          orientations.set(event.sessionID, await orientation(project.board, cwd, event.sessionID));
          turnNews.delete(event.sessionID);
          return;
        }
        const news = await ownerNews(project.board, cwd, event.sessionID).catch(() => null);
        if (news) turnNews.set(event.sessionID, news);
        else turnNews.delete(event.sessionID);
      }));

      await register(ctx.session.hook("context", async (event) => {
        if (!Array.isArray(event.system) || await isChild(event.sessionID)) return;
        let base = orientations.get(event.sessionID);
        if (base === undefined) {
          base = await orientation(project.board, cwd, event.sessionID);
          orientations.set(event.sessionID, base);
        }
        event.system.push({ type: "text", text: base });
        const news = turnNews.get(event.sessionID);
        if (news) event.system.push({ type: "text", text: news });
      }));
    }

    if (ctx.tool?.hook) {
      await register(ctx.tool.hook("execute.after", () => {
        sync();
      }));
    }

    const controller = new AbortController();
    if (ctx.event?.subscribe) {
      void (async () => {
        try {
          for await (const _event of ctx.event!.subscribe!({ types: SYNC_EVENTS, signal: controller.signal })) {
            sync();
          }
        } catch {
          // Stream aborted on plugin unload or server shutdown.
        }
      })();
    }

    return async () => {
      controller.abort();
      for (const registration of registrations) {
        await registration.dispose?.();
      }
    };
  },
};
