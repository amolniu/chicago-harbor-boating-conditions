import { describe, expect, it } from "vitest";
import createNextServer from "next";
import { installPrepareOnce } from "./prepareOnce.mjs";

// A stand-in shaped like Next 16's NextCustomServer: prepare() is NOT idempotent (it rebuilds
// `init` on every call, as getRequestHandlers() does), and handlers are read through getInit().
// Each test gets its own class because the patch mutates the prototype.
function makeFake(opts: { failFirst?: number } = {}) {
  let calls = 0;
  let failuresLeft = opts.failFirst ?? 0;
  class FakeCustomServer {
    options: { dev?: boolean; dir?: string };
    init?: { build: number };
    constructor(options: { dev?: boolean; dir?: string }) {
      this.options = options;
    }
    getInit() {
      if (!this.init) throw new Error("prepare() must be called first");
      return this.init;
    }
    async prepare() {
      const build = ++calls;
      await new Promise((r) => setTimeout(r, 5));
      if (failuresLeft > 0) {
        failuresLeft--;
        throw new Error(`init ${build} failed`);
      }
      this.init = { build };
    }
  }
  const createServer = (o: { dev?: boolean; dir?: string }) => new FakeCustomServer(o);
  return { FakeCustomServer, createServer, calls: () => calls };
}

describe("installPrepareOnce", () => {
  it("runs the real prepare() once, then every later call reuses that server", async () => {
    const f = makeFake();
    expect(installPrepareOnce(f.createServer, "/app")).toBe("patched");
    const server = f.createServer({ dev: false, dir: "/app" });
    await server.prepare();
    const first = server.getInit();
    for (let i = 0; i < 50; i++) await server.prepare();
    expect(f.calls()).toBe(1);
    expect(server.getInit()).toBe(first);
  });

  it("shares one in-flight preparation between concurrent first calls", async () => {
    const f = makeFake();
    installPrepareOnce(f.createServer, "/app");
    const server = f.createServer({ dev: false });
    await Promise.all(Array.from({ length: 20 }, () => server.prepare()));
    expect(f.calls()).toBe(1);
    expect(server.getInit().build).toBe(1);
  });

  it("does not cache a failed preparation: the next call retries", async () => {
    const f = makeFake({ failFirst: 1 });
    installPrepareOnce(f.createServer, "/app");
    const server = f.createServer({ dev: false });
    await expect(server.prepare()).rejects.toThrow("init 1 failed");
    await server.prepare();
    await server.prepare();
    expect(f.calls()).toBe(2);
    expect(server.getInit().build).toBe(2);
  });

  it("treats a server prepared before the patch was installed as ready", async () => {
    // firebase-frameworks' first prepare() is what loads next.config.mjs and installs the patch.
    const f = makeFake();
    const server = f.createServer({ dev: false });
    await server.prepare();
    installPrepareOnce(f.createServer, "/app");
    await server.prepare();
    expect(f.calls()).toBe(1);
  });

  it("leaves dev servers on the original behaviour", async () => {
    const f = makeFake();
    installPrepareOnce(f.createServer, "/app");
    const server = f.createServer({ dev: true });
    await server.prepare();
    await server.prepare();
    expect(f.calls()).toBe(2);
  });

  it("keeps state per server instance", async () => {
    const f = makeFake();
    installPrepareOnce(f.createServer, "/app");
    const a = f.createServer({ dev: false });
    const b = f.createServer({ dev: false });
    await Promise.all([a.prepare(), b.prepare(), a.prepare(), b.prepare()]);
    expect(f.calls()).toBe(2);
    expect(a.getInit()).not.toBe(b.getInit());
  });

  it("is idempotent: installing again (config re-evaluated) does not wrap twice", async () => {
    const f = makeFake();
    expect(installPrepareOnce(f.createServer, "/app")).toBe("patched");
    const wrapped = f.FakeCustomServer.prototype.prepare;
    expect(installPrepareOnce(f.createServer, "/app")).toBe("already-patched");
    expect(f.FakeCustomServer.prototype.prepare).toBe(wrapped);
  });

  it("decides 'prepared' through getInit(), so it doesn't depend on Next's field name", async () => {
    let calls = 0;
    class PrivateFieldServer {
      #init?: object;
      options = { dev: false };
      getInit() {
        if (!this.#init) throw new Error("prepare() must be called first");
        return this.#init;
      }
      async prepare() {
        calls++;
        this.#init = {};
      }
    }
    expect(installPrepareOnce(() => new PrivateFieldServer(), "/app")).toBe("patched");
    const server = new PrivateFieldServer();
    for (let i = 0; i < 10; i++) await server.prepare();
    expect(calls).toBe(1);
  });

  it("refuses a server whose getInit() works before prepare() (it would never be prepared)", () => {
    class AlwaysReady {
      getInit() {
        return undefined;
      }
      async prepare() {}
    }
    const original = AlwaysReady.prototype.prepare;
    expect(installPrepareOnce(() => new AlwaysReady(), "/app")).toBe("unsupported");
    expect(AlwaysReady.prototype.prepare).toBe(original);
  });

  it("reports an unexpected Next shape as unsupported and changes nothing", () => {
    expect(installPrepareOnce(() => { throw new Error("no"); }, "/app")).toBe("unsupported");
    expect(installPrepareOnce(() => ({}), "/app")).toBe("unsupported");

    class NoGetInit {
      async prepare() {}
    }
    const original = NoGetInit.prototype.prepare;
    expect(installPrepareOnce(() => new NoGetInit(), "/app")).toBe("unsupported");
    expect(NoGetInit.prototype.prepare).toBe(original);
  });

  // Guards Next upgrades: if Next's custom server stops looking like this, the production
  // patch would log "NOT patched" and the per-request leak would return. Fail here instead.
  // (What it can't check without a full build: that getInit() succeeds after a real prepare().
  // If that broke, Next's own request handler would break with it.)
  it("supports the installed Next.js custom server", () => {
    const create = createNextServer as unknown as (o: object) => { getInit(): unknown };
    expect(() => create({ dev: false, dir: process.cwd() }).getInit()).toThrow();
    expect(installPrepareOnce(create, process.cwd())).toMatch(/^(patched|already-patched)$/);
  });
});
