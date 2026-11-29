import Phaser from "phaser";
import { SceneKeys, fadeIn, switchScene } from "./keys";
import { MAX_PLAYERS, MIN_PLAYERS, net } from "../net";
import { fadeOverlay, h, mountOverlay } from "../ui/dom";
import { ART_BASE, addBackdrop, playerColor, preloadArt } from "./art";

// ---------- shared styles (pixel-art classes live in styles.css) ----------

const card = "px-panel w-full max-w-md px-3 py-2 text-ink";
const input = "px-input w-full px-3 py-2.5 text-lg";
const btnPrimary = "px-btn px-btn-primary";
const btnSecondary = "px-btn px-btn-secondary";
const btnDanger = "px-btn px-btn-danger px-btn-sm";
const btnSmall = "px-btn px-btn-sm";
const label = "mb-1.5 block text-sm font-bold text-muted uppercase";
const errorBox =
  "hidden border-[3px] border-berry bg-berry/10 px-3 py-2 text-sm text-berry";
const divider = "h-[3px] flex-1 bg-parchment-dark";

/** A pixel-art icon (white with an ink outline), shown at 2x its native size. */
function icon(name: string, extra = "") {
  return h("img", {
    src: `${ART_BASE}ui/icon_${name}.png`,
    alt: "",
    class: `pixelated size-5 shrink-0 ${extra}`,
  });
}

// Create / join a lobby, then wait in it until the host starts the game.
// The UI is HTML over the canvas (text inputs are painful in Phaser); it is
// rebuilt from the server views whenever they change.
export class LobbyScene extends Phaser.Scene {
  private root!: HTMLElement;
  private view: "loading" | "join" | "lobby" | null = null;
  private busy = false;
  private error: string | null = null;

  // Elements updated in place, so typing in an input is never interrupted.
  private refs: Record<string, HTMLElement> = {};

  constructor() {
    super(SceneKeys.Lobby);
  }

  preload() {
    preloadArt(this);
  }

  create() {
    fadeIn(this);
    addBackdrop(this);
    this.view = null;
    this.busy = false;
    this.error = null;
    this.root = mountOverlay(this);

    const off = net.onChange(() => this.sync());
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, off);
    this.sync();

    this.input.keyboard?.on("keydown-ESC", () => {
      // Only from the join screen: leaving the lobby should be deliberate.
      if (this.view === "join") this.goTo(SceneKeys.Menu);
    });
  }

  private goTo(key: typeof SceneKeys.Menu | typeof SceneKeys.Game) {
    fadeOverlay(this.root);
    switchScene(this, key);
  }

  // Pick the view that matches server state, then refresh it.
  private sync() {
    if (net.game()) {
      this.goTo(SceneKeys.Game);
      return;
    }

    const next = !net.synced ? "loading" : net.lobby() ? "lobby" : "join";
    // The loading card has no inputs, so just rebuild it to refresh the status.
    if (next !== this.view || next === "loading") {
      this.view = next;
      this.error = null;
      this.root.replaceChildren(
        next === "loading"
          ? this.buildLoading()
          : next === "join"
            ? this.buildJoin()
            : this.buildLobby(),
      );
    }

    if (this.view === "join") this.updateJoin();
    if (this.view === "lobby") this.updateLobby();
  }

  // Run a reducer call, showing errors in the card and blocking double clicks.
  private async run(fn: Parameters<typeof net.call>[0]) {
    if (this.busy) return;
    this.busy = true;
    this.error = null;
    this.sync();
    const err = await net.call(fn);
    this.busy = false;
    this.error = err;
    if (this.scene.isActive()) this.sync();
  }

  // ---------- loading ----------

  private buildLoading() {
    return h(
      "div",
      { class: `${card} text-center` },
      h("p", { class: "text-lg text-muted" }, statusText()),
    );
  }

  // ---------- join / create ----------

  private buildJoin() {
    const username = h("input", {
      class: input,
      placeholder: "Your name",
      maxLength: 20,
      value: net.savedUsername,
      autocomplete: "off",
      on: { input: () => this.updateJoin() },
    });

    const code = h("input", {
      class: `${input} text-center text-2xl font-bold tracking-[0.3em] uppercase`,
      placeholder: "ABCD",
      maxLength: 4,
      autocomplete: "off",
      spellcheck: false,
      on: {
        input: () => {
          code.value = code.value.replace(/[^a-z]/gi, "").toUpperCase();
          this.updateJoin();
        },
        keydown: (e) => {
          if (e.key === "Enter") join();
        },
      },
    });

    const name = () => {
      const n = username.value.trim();
      net.savedUsername = n;
      return n;
    };
    const create = () =>
      this.run((c) => c.reducers.createLobby({ username: name() }));
    const join = () => {
      if (this.refs.join.hasAttribute("disabled")) return;
      this.run((c) =>
        c.reducers.joinLobby({ username: name(), code: code.value }),
      );
    };

    const createBtn = h(
      "button",
      { class: `${btnPrimary} w-full`, on: { click: create } },
      icon("play"),
      "Create lobby",
    );
    const joinBtn = h(
      "button",
      { class: `${btnSecondary} shrink-0`, on: { click: join } },
      "Join",
    );

    const error = h("p", { class: errorBox });
    const status = h("p", { class: "text-sm font-bold text-sun" });
    const activeGames = h("p", { class: "text-sm text-muted" });

    this.refs = {
      username,
      code,
      create: createBtn,
      join: joinBtn,
      error,
      status,
      activeGames,
    };

    // Focus the first empty field.
    requestAnimationFrame(() => (username.value ? code : username).focus());

    return h(
      "div",
      { class: card },
      h("h1", { class: "mb-6 text-center text-4xl font-bold" }, "Play PopTag"),
      h(
        "div",
        { class: "space-y-5" },
        h("div", {}, h("label", { class: label }, "Name"), username),
        createBtn,
        h(
          "div",
          { class: "flex items-center gap-3 text-sm text-muted" },
          h("div", { class: divider }),
          "or join a friend",
          h("div", { class: divider }),
        ),
        h(
          "div",
          {},
          h("label", { class: label }, "Lobby code"),
          h("div", { class: "flex gap-2" }, code, joinBtn),
        ),
        error,
        status,
      ),
      h(
        "div",
        {
          class:
            "mt-6 flex items-center justify-between border-t-[3px] border-parchment-dark pt-4",
        },
        h(
          "button",
          {
            class: btnSmall,
            on: { click: () => this.goTo(SceneKeys.Menu) },
          },
          icon("back"),
          "Back",
        ),
        activeGames,
      ),
    );
  }

  private updateJoin() {
    const r = this.refs;
    const connected = net.status === "connected";
    const hasName = (r.username as HTMLInputElement).value.trim().length > 0;
    const hasCode = (r.code as HTMLInputElement).value.length === 4;

    setDisabled(r.create, !connected || !hasName || this.busy);
    setDisabled(r.join, !connected || !hasName || !hasCode || this.busy);

    showError(r.error, this.error);
    r.status.textContent = connected ? "" : statusText();

    const n = net.activeGames().length;
    r.activeGames.textContent =
      n === 0 ? "No games running" : `${n} game${n === 1 ? "" : "s"} running`;
  }

  // ---------- in a lobby ----------

  private buildLobby() {
    const codeEl = h("span", {
      class: "text-5xl font-bold tracking-[0.25em]",
    });
    const copyBtn = h(
      "button",
      {
        class: btnSmall,
        on: {
          click: () => {
            const code = net.lobby()?.code;
            if (!code) return;
            void navigator.clipboard?.writeText(code);
            copyBtn.textContent = "Copied";
            this.time.delayedCall(1200, () => (copyBtn.textContent = "Copy"));
          },
        },
      },
      "Copy",
    );

    const count = h("span", { class: "text-sm font-bold text-muted" });
    const list = h("ul", { class: "space-y-2" });
    const hint = h("p", { class: "text-center text-sm text-muted" });
    const error = h("p", { class: errorBox });
    const status = h("p", { class: "text-center text-sm font-bold text-sun" });

    const ready = h("button", {
      class: `${btnSecondary} flex-1`,
      on: { click: () => this.run((c) => c.reducers.toggleReady({})) },
    });
    const start = h(
      "button",
      {
        class: `${btnPrimary} flex-1`,
        on: { click: () => this.run((c) => c.reducers.startGame({})) },
      },
      icon("play"),
      "Start game",
    );
    const leave = h(
      "button",
      {
        class: btnDanger,
        on: { click: () => this.run((c) => c.reducers.leaveLobby({})) },
      },
      "Leave lobby",
    );

    this.refs = {
      code: codeEl,
      count,
      list,
      hint,
      error,
      status,
      ready,
      start,
    };

    return h(
      "div",
      { class: card },
      h(
        "div",
        { class: "mb-6 text-center" },
        h("p", { class: label }, "Lobby code"),
        h(
          "div",
          { class: "flex items-center justify-center gap-2" },
          codeEl,
          copyBtn,
        ),
        h(
          "p",
          { class: "mt-1 text-sm text-muted" },
          "Share it so friends can join",
        ),
      ),
      h(
        "div",
        { class: "mb-2 flex items-baseline justify-between" },
        h("h2", { class: "text-xl font-bold" }, "Players"),
        count,
      ),
      list,
      h(
        "div",
        { class: "mt-6 space-y-3" },
        error,
        h("div", { class: "flex gap-2" }, ready, start),
        hint,
        status,
      ),
      h(
        "div",
        { class: "mt-4 flex justify-center border-t-[3px] border-parchment-dark pt-4" },
        leave,
      ),
    );
  }

  private updateLobby() {
    const r = this.refs;
    const lobby = net.lobby();
    if (!lobby) return;

    const members = net.members();
    const me = members.find((m) => net.isMe(m.id));
    const amHost = net.isHost();
    const connected = net.status === "connected";
    const allReady = members.every((m) => m.ready);
    const enough = members.length >= MIN_PLAYERS;

    r.code.textContent = lobby.code;
    r.count.textContent = `${members.length} / ${MAX_PLAYERS}`;

    r.list.replaceChildren(
      ...members.map((m) => {
        const isMe = net.isMe(m.id);
        // Same colour the player will have in the arena.
        const color = playerColor(m.id, members);
        return h(
          "li",
          {
            class: `flex items-center gap-3 border-[3px] border-ink px-2 py-1.5 shadow-[inset_0_-3px_0_var(--color-parchment-dark)] ${
              isMe ? "bg-parchment-light" : "bg-parchment"
            }`,
          },
          h("img", {
            src: `${ART_BASE}players/portrait_${color}.png`,
            alt: color,
            class: `pixelated size-12 shrink-0 ${m.online ? "" : "opacity-40 grayscale"}`,
            title: m.online ? "Online" : "Reconnecting",
          }),
          h(
            "span",
            { class: "flex min-w-0 flex-1 items-center gap-1.5 text-lg font-bold" },
            h("span", { class: "truncate" }, m.username),
            isMe && h("span", { class: "shrink-0 font-normal text-muted" }, "(you)"),
            m.isHost && icon("crown"),
            !m.online &&
              h(
                "span",
                { class: "shrink-0 text-xs font-normal text-muted" },
                "reconnecting…",
              ),
          ),
          m.ready
            ? h(
                "span",
                {
                  class:
                    "flex items-center gap-1 border-[3px] border-ink bg-leaf px-1.5 py-0.5 text-sm font-bold text-parchment-light",
                },
                icon("check", "size-4"),
                "Ready",
              )
            : h("span", { class: "text-sm text-muted" }, "Not ready"),
          amHost &&
            !isMe &&
            h(
              "button",
              {
                class: "px-btn px-btn-danger px-btn-sm min-h-0! px-0!",
                title: `Kick ${m.username}`,
                ariaLabel: `Kick ${m.username}`,
                on: {
                  click: () =>
                    this.run((c) => c.reducers.kickPlayer({ target: m.id })),
                },
              },
              icon("close"),
            ),
        );
      }),
      // Empty slots make the player cap visible.
      ...Array.from({ length: Math.max(0, MAX_PLAYERS - members.length) }, () =>
        h(
          "li",
          {
            class:
              "flex items-center gap-3 border-[3px] border-dashed border-parchment-deep bg-parchment-dark/40 px-2 py-1.5 text-sm text-muted",
          },
          h("div", { class: "size-12 shrink-0 border-[3px] border-dashed border-parchment-deep" }),
          "Waiting for player…",
        ),
      ),
    );

    r.ready.textContent = me?.ready ? "Cancel ready" : "Ready up";
    setDisabled(r.ready, !connected || this.busy);

    r.start.classList.toggle("hidden", !amHost);
    setDisabled(r.start, !connected || this.busy || !enough || !allReady);

    r.hint.textContent = !enough
      ? `Need at least ${MIN_PLAYERS} players to start`
      : !allReady
        ? "Waiting for everyone to ready up"
        : amHost
          ? "Everyone's ready!"
          : "Waiting for the host to start";

    showError(r.error, this.error);
    r.status.textContent = connected ? "" : statusText();
  }
}

// ---------- helpers ----------

function setDisabled(el: HTMLElement, disabled: boolean) {
  (el as HTMLButtonElement).disabled = disabled;
}

function showError(el: HTMLElement, message: string | null) {
  el.textContent = message ?? "";
  el.classList.toggle("hidden", !message);
}

function statusText() {
  switch (net.status) {
    case "connecting":
      return "Connecting to server…";
    case "reconnecting":
      return "Connection lost, reconnecting…";
    case "offline":
      return "Can't reach the server. Refresh to try again.";
    case "connected":
      return "Loading…";
  }
}
