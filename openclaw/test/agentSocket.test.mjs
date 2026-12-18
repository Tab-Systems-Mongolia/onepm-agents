import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { connectAgentSocket } from "../src/services/agentSocket.mjs";

// A socket the test opens and closes by hand.
const fakeSockets = () => {
  const sockets = [];
  const create = (url, apiKey, clientId) => {
    const listeners = {};
    const socket = {
      url,
      apiKey,
      clientId,
      bufferedAmount: 0,
      send: () => {},
      close: () => {},
      addEventListener: (name, listener) => {
        listeners[name] = listener;
      },
      emit: (name, event = {}) => listeners[name]?.(event),
    };
    sockets.push(socket);
    return socket;
  };
  return { sockets, create };
};

afterEach(() => mock.timers.reset());

describe("agent socket", () => {
  const start = (replacedRetryMs = 1000) => {
    mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
    const { sockets, create } = fakeSockets();
    const replaced = [];
    const handle = connectAgentSocket({
      baseUrl: "https://onepm.example",
      apiKey: "key",
      onWake: () => {},
      onReplaced: () => replaced.push(true),
      log: () => {},
      createSocket: create,
      replacedRetryMs,
    });
    return { sockets, replaced, handle };
  };

  it("sends one client id for every connection of the process", () => {
    const { sockets, handle } = start();
    sockets[0].emit("open");
    sockets[0].emit("close", { code: 1006 });
    mock.timers.tick(5000);
    assert.equal(sockets.length, 2);
    assert.match(sockets[0].clientId, /^[\w-]{8,64}$/);
    assert.equal(sockets[1].clientId, sockets[0].clientId);
    handle.stop();
  });

  it("tries again once after a takeover, and stays offline after a second one", () => {
    const { sockets, replaced, handle } = start();
    sockets[0].emit("open");
    sockets[0].emit("close", { code: 4409 });
    assert.deepEqual(replaced, []);
    mock.timers.tick(999);
    assert.equal(sockets.length, 1);
    mock.timers.tick(1);
    assert.equal(sockets.length, 2);
    sockets[1].emit("open");
    sockets[1].emit("close", { code: 4409 });
    assert.deepEqual(replaced, [true]);
    mock.timers.tick(10_000);
    assert.equal(sockets.length, 2);
    handle.stop();
  });

  it("gives a connection that lasted the retry again", () => {
    const { sockets, replaced, handle } = start();
    sockets[0].emit("open");
    sockets[0].emit("close", { code: 4409 });
    mock.timers.tick(1000);
    sockets[1].emit("open");
    mock.timers.tick(1000);
    sockets[1].emit("close", { code: 4409 });
    assert.deepEqual(replaced, []);
    mock.timers.tick(1000);
    assert.equal(sockets.length, 3);
    handle.stop();
  });
});
