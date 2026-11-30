import Phaser from "phaser";
import {
  SceneKeys,
  fadeIn,
  sceneForGame,
  switchScene,
  type SceneKey,
} from "./keys";
import { MAX_PLAYERS, MIN_PLAYERS, net } from "../net";
import { fadeOverlay, h, mountOverlay } from "../ui/dom";
import {
  ART_BASE,
  PLAYER_TINTS,
  addBackdrop,
  playerColor,
  preloadArt,
  type PlayerColor,
} from "./art";
import { COLS, MAP, ROWS, SPAWNS, TILE, Tile } from "../shared/map";
import manifest from "../generated/pixel-art-manifest.json";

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

/** Must match chat_max_length in spacetimedb/src/config.ts. */
const CHAT_MAX = 200;
/** Map preview tile size, in canvas px. */
const MAP_PX = 16;
const TILESET = manifest.files.tileset.path;
/** Name colours in chat: darker than the body tints, to read on parchment. */
const NAME_COLORS: Record<PlayerColor, string> = {
  red: "#c2362b",
  blue: "#2a62c4",
  green: "#2c7a3b",
  yellow: "#a8721a",
};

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

  }

  private goTo(key: SceneKey) {
    fadeOverlay(this.root);
    switchScene(this, key);
  }

  // Pick the view that matches server state, then refresh it.
  private sync() {
    const scene = sceneForGame();
    if (scene !== SceneKeys.Lobby) {
      this.goTo(scene);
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
          icon("home"),
          "Home",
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
  //
  // Two columns: players and chat on the left, the map and the big ready
  // button on the right. Stacks on narrow screens.

  private chatKey = "";
  private mapKey = "";
  private sending = false;

  private buildLobby() {
    this.chatKey = "";
    this.mapKey = "";
    this.sending = false;

    // --- header: room code, player count, leave ---
    const codeEl = h("span", {
      class: "text-3xl font-bold tracking-[0.25em]",
    });
    const copyBtn = h(
      "button",
      {
        class: btnSmall,
        title: "Copy the room code",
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
    const leave = h(
      "button",
      {
        class: btnDanger,
        on: { click: () => this.run((c) => c.reducers.leaveLobby({})) },
      },
      icon("exit"),
      "Leave",
    );

    const header = h(
      "div",
      {
        class:
          "mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 border-b-[3px] border-parchment-dark pb-3",
      },
      h(
        "span",
        {
          class:
            "border-[3px] border-ink bg-ink px-2 py-0.5 text-sm font-bold text-parchment-light uppercase",
        },
        "Room",
      ),
      codeEl,
      copyBtn,
      h("span", { class: "flex-1" }),
      count,
      leave,
    );

    // --- player slots ---
    const slots = h("ul", { class: "grid grid-cols-2 gap-2 sm:grid-cols-4" });

    // --- chat ---
    const log = h("ul", {
      class:
        "px-input h-40 space-y-0.5 overflow-y-auto px-2 py-1.5 text-[0.95rem] leading-snug break-words sm:h-48",
      ariaLive: "polite",
    });
    const chatInput = h("input", {
      class: `${input} min-w-0 flex-1 py-1.5! text-base!`,
      placeholder: "Say something…",
      maxLength: CHAT_MAX,
      autocomplete: "off",
      ariaLabel: "Chat message",
      on: {
        keydown: (e) => {
          if (e.key === "Enter") void this.sendChat();
        },
        input: () => this.updateChatInput(),
      },
    });
    const sendBtn = h(
      "button",
      {
        class: `${btnSmall} shrink-0`,
        on: { click: () => void this.sendChat() },
      },
      "Send",
    );
    const chatError = h("p", { class: "hidden text-sm text-berry" });

    const chat = h(
      "section",
      { class: "mt-3" },
      h(
        "div",
        { class: "flex" },
        h(
          "span",
          {
            class:
              "-mb-[3px] border-[3px] border-b-0 border-ink bg-parchment-light px-3 py-0.5 text-sm font-bold",
          },
          "Chat",
        ),
      ),
      log,
      h("div", { class: "mt-2 flex gap-2" }, chatInput, sendBtn),
      chatError,
    );

    // --- right column: map, hint, ready / start ---
    const map = h("canvas", {
      width: COLS * MAP_PX,
      height: ROWS * MAP_PX,
      class: "pixelated block h-auto w-full border-[3px] border-ink",
    });
    const mapPlayers = h("span", { class: "font-bold" });
    const hint = h("p", { class: "text-center text-sm text-muted" });
    const error = h("p", { class: errorBox });
    const status = h("p", { class: "text-center text-sm font-bold text-sun" });

    const ready = h("button", {
      class: `${btnPrimary} px-btn-lg w-full`,
      on: { click: () => this.run((c) => c.reducers.toggleReady({})) },
    });
    const start = h(
      "button",
      {
        class: `${btnSecondary} w-full`,
        on: { click: () => this.run((c) => c.reducers.startGame({})) },
      },
      icon("play"),
      "Start game",
    );

    const infoRow = (k: string, v: Node | string) =>
      h(
        "div",
        {
          class:
            "flex justify-between border-b-2 border-dashed border-parchment-dark py-0.5 last:border-0",
        },
        h("span", { class: "text-muted" }, k),
        v,
      );

    const side = h(
      "aside",
      { class: `${card} flex flex-col gap-3 lg:w-80 lg:max-w-none` },
      h("p", { class: `${label} mb-0!` }, "Map"),
      map,
      h(
        "div",
        { class: "text-sm" },
        infoRow("Players", mapPlayers),
        infoRow("Size", h("span", { class: "font-bold" }, `${COLS} × ${ROWS}`)),
      ),
      h("div", { class: "flex-1" }),
      error,
      hint,
      status,
      ready,
      start,
    );

    this.refs = {
      code: codeEl,
      count,
      slots,
      log,
      chatInput,
      sendBtn,
      chatError,
      map,
      mapPlayers,
      hint,
      error,
      status,
      ready,
      start,
    };

    return h(
      "div",
      { class: "flex w-full max-w-5xl flex-col gap-3 lg:flex-row" },
      h(
        "main",
        { class: `${card} max-w-none! min-w-0 flex-1` },
        header,
        slots,
        chat,
      ),
      side,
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
    const readyCount = members.filter((m) => m.ready).length;

    r.code.textContent = lobby.code;
    r.count.textContent = `${members.length} / ${MAX_PLAYERS} players`;
    r.mapPlayers.textContent = `${members.length} / ${MAX_PLAYERS}`;

    r.slots.replaceChildren(
      ...members.map((m) => this.slot(m, members, amHost)),
      // Empty slots make the player cap visible.
      ...Array.from({ length: Math.max(0, MAX_PLAYERS - members.length) }, () =>
        h(
          "li",
          {
            class:
              "flex flex-col border-[3px] border-dashed border-parchment-deep bg-parchment-dark/40",
          },
          h(
            "div",
            {
              class:
                "flex aspect-square items-center justify-center text-sm text-muted",
            },
            "Open",
          ),
          h("div", { class: "h-[30px] border-t-[3px] border-dashed border-parchment-deep" }),
          h("div", { class: "h-[30px] border-t-[3px] border-dashed border-parchment-deep" }),
        ),
      ),
    );

    this.updateChat(members);
    this.updateMap(members);

    r.ready.textContent = me?.ready ? "Cancel ready" : "Ready!";
    setDisabled(r.ready, !connected || this.busy);

    r.start.classList.toggle("hidden", !amHost);
    setDisabled(r.start, !connected || this.busy || !enough || !allReady);

    r.hint.textContent = !enough
      ? `Need at least ${MIN_PLAYERS} players to start`
      : !allReady
        ? `${readyCount} / ${members.length} ready`
        : amHost
          ? "Everyone's ready! Start when you like"
          : "Everyone's ready, waiting for the host";

    showError(r.error, this.error);
    r.status.textContent = connected ? "" : statusText();
    this.updateChatInput();
  }

  /** One player's card: portrait on their colour, name, ready plate. */
  private slot(
    m: ReturnType<typeof net.members>[number],
    members: ReturnType<typeof net.members>,
    amHost: boolean,
  ) {
    const isMe = net.isMe(m.id);
    // Same colour the player will have in the arena.
    const color = playerColor(m.id, members);
    const tint = cssColor(PLAYER_TINTS[color]);

    return h(
      "li",
      {
        class: `relative flex flex-col border-[3px] border-ink bg-parchment-light shadow-[0_3px_0_var(--color-ink)] ${
          isMe ? "outline-[3px] outline-offset-2 outline-sky" : ""
        }`,
        title: isMe ? "You" : m.online ? "" : "Reconnecting",
      },
      // Portrait on a checker of the player's colour.
      h(
        "div",
        {
          class: "relative flex aspect-square items-center justify-center",
          style: `background: repeating-conic-gradient(${tint} 0 25%, color-mix(in srgb, ${tint} 80%, white) 0 50%) 0 0 / 24px 24px`,
        },
        h("img", {
          src: `${ART_BASE}players/portrait_${color}.png`,
          alt: color,
          class: `pixelated w-3/4 drop-shadow-[0_3px_0_rgba(27,20,38,0.35)] ${
            m.online ? "" : "opacity-40 grayscale"
          }`,
        }),
        m.isHost &&
          h(
            "span",
            {
              class:
                "absolute top-1 left-1 flex items-center gap-1 border-[3px] border-ink bg-sun px-1 text-xs font-bold text-parchment-light uppercase",
            },
            icon("crown", "size-4"),
            "Host",
          ),
        !m.online &&
          h(
            "span",
            {
              class:
                "absolute inset-x-1 bottom-1 bg-ink/80 text-center text-xs text-parchment-light",
            },
            "reconnecting…",
          ),
        amHost &&
          !isMe &&
          h(
            "button",
            {
              class:
                "absolute top-1 right-1 flex size-7 cursor-pointer items-center justify-center border-[3px] border-ink bg-berry hover:brightness-110",
              title: `Kick ${m.username}`,
              ariaLabel: `Kick ${m.username}`,
              on: {
                click: () =>
                  this.run((c) => c.reducers.kickPlayer({ target: m.id })),
              },
            },
            icon("close", "size-4"),
          ),
      ),
      // Name plate
      h(
        "div",
        {
          class:
            "flex h-[30px] items-center justify-center gap-1 border-t-[3px] border-ink px-1 font-bold",
        },
        h("span", { class: "truncate" }, m.username),
        isMe && h("span", { class: "shrink-0 font-normal text-muted" }, "(you)"),
      ),
      // Ready plate
      h(
        "div",
        {
          class: `flex h-[30px] items-center justify-center border-t-[3px] border-ink text-lg font-bold tracking-wider uppercase ${
            m.ready ? "bg-ink text-sun-bright" : "bg-parchment-dark text-parchment-deep"
          }`,
        },
        m.ready ? "Ready" : "Not ready",
      ),
    );
  }

  // ---------- chat ----------

  /** Rebuild the chat log when a line arrives or leaves; keep scroll. */
  private updateChat(members: ReturnType<typeof net.members>) {
    const lines = net.chat();
    const colors = members.map((m) => m.id.toHexString()).join();
    const key = `${lines.map((l) => l.id).join()}|${colors}`;
    if (key === this.chatKey) return;
    this.chatKey = key;

    const log = this.refs.log;
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 24;

    log.replaceChildren(
      h("li", { class: "font-bold text-berry" }, "Welcome to PopTag!"),
      ...lines.map((line) => {
        if (!line.sender) {
          return h("li", { class: "text-muted italic" }, `» ${line.text}`);
        }
        // Colour names by player slot; people who left fall back to ink.
        const i = members.findIndex((m) => m.id.isEqual(line.sender!));
        const name =
          i >= 0
            ? h(
                "span",
                {
                  class: "font-bold",
                  style: `color: ${NAME_COLORS[playerColor(members[i].id, members)]}`,
                },
                line.username,
              )
            : h("span", { class: "font-bold" }, line.username);
        return h(
          "li",
          { title: chatTime(line.sentAt) },
          name,
          h("span", { class: "text-muted" }, " : "),
          line.text,
        );
      }),
    );

    if (atBottom) log.scrollTop = log.scrollHeight;
  }

  private updateChatInput() {
    const r = this.refs;
    if (!r.chatInput) return;
    const text = (r.chatInput as HTMLInputElement).value.trim();
    setDisabled(
      r.sendBtn,
      net.status !== "connected" || this.sending || text.length === 0,
    );
  }

  private async sendChat() {
    const r = this.refs;
    const field = r.chatInput as HTMLInputElement;
    const text = field.value.trim();
    if (!text || this.sending) return;

    this.sending = true;
    this.updateChatInput();
    const err = await net.call((c) => c.reducers.sendChat({ text }));
    this.sending = false;
    if (!this.scene.isActive() || this.view !== "lobby") return;

    // Keep the text if it failed, so it can be sent again.
    if (!err && field.value.trim() === text) field.value = "";
    showError(r.chatError, err);
    this.updateChatInput();
    // Sending always jumps to the newest line.
    r.log.scrollTop = r.log.scrollHeight;
    field.focus();
  }

  // ---------- map preview ----------

  /** Draw the arena with each player's portrait on their spawn tile. */
  private updateMap(members: ReturnType<typeof net.members>) {
    const colors = members.map((m) => playerColor(m.id, members));
    const key = colors.join();
    if (key === this.mapKey) return;
    this.mapKey = key;

    const canvas = this.refs.map as HTMLCanvasElement;
    void loadImages(
      TILESET,
      ...colors.map((c) => `${ART_BASE}players/portrait_${c}.png`),
    ).then(([tiles, ...portraits]) => {
      // Rebuilt or redrawn since: skip this stale draw.
      if (this.refs.map !== canvas || this.mapKey !== key) return;
      const g = canvas.getContext("2d")!;
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = "high";
      const T = MAP_PX;
      const SRC = TILE;
      MAP.forEach((row, y) =>
        row.forEach((tile, x) => {
          // Ground under everything, so boxes sit on something.
          g.drawImage(tiles, 0, 0, SRC, SRC, x * T, y * T, T, T);
          if (tile !== Tile.Ground) {
            g.drawImage(tiles, tile * SRC, 0, SRC, SRC, x * T, y * T, T, T);
          }
        }),
      );
      // Portraits are bigger than a tile; keep them inside the canvas.
      const size = T * 1.75;
      const clamp = (v: number, max: number) => Math.min(Math.max(v, 0), max - size);
      portraits.forEach((img, i) => {
        const [sx, sy] = SPAWNS[i];
        const x = clamp(sx * T + T / 2 - size / 2, canvas.width);
        const y = clamp(sy * T + T / 2 - size / 2, canvas.height);
        g.drawImage(img, x, y, size, size);
      });
    });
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

function cssColor(n: number) {
  return `#${n.toString(16).padStart(6, "0")}`;
}

function chatTime(ts: { microsSinceUnixEpoch: bigint }) {
  return new Date(Number(ts.microsSinceUnixEpoch / 1000n)).toLocaleTimeString(
    [],
    { hour: "2-digit", minute: "2-digit" },
  );
}

// Images for the map preview, loaded once and shared.
const imageCache = new Map<string, Promise<HTMLImageElement>>();
function loadImages(...srcs: string[]) {
  return Promise.all(
    srcs.map((src) => {
      let p = imageCache.get(src);
      if (!p) {
        p = new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = reject;
          img.src = src;
        });
        imageCache.set(src, p);
      }
      return p;
    }),
  );
}
