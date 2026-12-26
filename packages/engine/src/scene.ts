import Phaser from "phaser";

import { type ControlInput, controlInputs } from "../../shared/src/controls.ts";
import { COVER_HEIGHT, COVER_WIDTH } from "../../shared/src/cover.ts";
import { DEFAULT_COLOR } from "../../shared/src/game-code.ts";
import { LINE_HEIGHT, TITLE_SHOT } from "../../shared/src/title-screen.ts";
import { hasSound, playMusic, playSound, stopMusic } from "./audio";
import { hasBuiltin } from "./builtin-sounds.js";
import { TITLE_COLORS, toColorNumber, toCssColor } from "./color";
import { inputOfButton } from "./controls";
import { DebugView, describeObjects } from "./debug";
import type { HitboxInput } from "./hitbox";
import { GGObject, hit } from "./objects";
import { errorMessageOf, findGameLine, hintFor, showErrorOverlay } from "./overlay";
import { isTouching, stepPhysics } from "./physics";
import { PlayLog } from "./play-log";
import { runtime } from "./runtime";
import { BUTTON_NAMES, type ButtonName, type GameDefinition, type GameResult } from "./types";

/** オリジナル素材の ID（icon-mine-k7q2xm など。部員が用意した素材）。効果音・BGM はファイルも代わりの素材もなければ鳴らないだけ */
const OWN_ID_RE = /^(icon|bg)-mine-[a-z0-9][a-z0-9-]*$/;
const COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const EMOJI_RE = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u;

export const WIDTH = 1280;
export const HEIGHT = 720;
export const MAX_TIME_LIMIT = 90;
export const DEFAULT_TIME_LIMIT = 30;

const FONT =
  'system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Yu Gothic UI", Meiryo, sans-serif';
/** 見出しの書体の名前（index.ts が読み込む） */
export const HEADING_FONT = "GG Heading";
const EMOJI_FONT = '"Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif';
const UI_DEPTH = 10000;
/** タイトル画面の、文字のふちやボタンの文字の色 */
const INK = "#0d1b2a";
/** 終わってから、星と点数を出すまでの間（秒）。このあいだに画面を暗くする */
const ENDING_SEC = 0.8;
/** 結果の画面で、最初の星を出すまでと、次の星までの間（秒）。文化祭は2.8秒で次へ進むので、その中に収める */
const FIRST_STAR_SEC = 0.4;
const NEXT_STAR_SEC = 0.35;
/** 結果の画面に出す文字の長さ。文化祭では2.8秒で次へ進むので、その間に読める長さにする */
const RESULT_TEXT_MAX = { heading: 12, score: 16, message: 24 };
/** ヒットストップの長さ（秒） */
const HIT_STOP_SEC = 0.08;
const HIT_STOP_MAX_SEC = 0.3;
const CONFETTI_COLORS = [0xffd54f, 0x4fc3f7, 0xf2705a, 0x8bd450, 0xc9a2ff];
/** 動きを減らす設定の人には、画面の動きを付けない */
const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const KEY_MAP: Record<ButtonName, string[]> = {
  up: ["UP", "W"],
  down: ["DOWN", "S"],
  left: ["LEFT", "A"],
  right: ["RIGHT", "D"],
  space: ["SPACE"],
  shift: ["SHIFT"],
};
const BUTTON_LABELS: Record<ButtonName, string> = {
  up: "上",
  down: "下",
  left: "左",
  right: "右",
  space: "スペース",
  shift: "シフト",
};
/** 0.4 までのボタン名。前に作った作品が動くように、読みかえる */
const OLD_NAMES: Record<string, ButtonName> = { a: "space", b: "shift" };

/** 始めるための操作の名前 */
const startAction = () => (runtime.touch ? "タップ" : "スペース / クリック ");

type Phase = "title" | "countdown" | "play" | "ending" | "result" | "error";

interface Timer {
  at: number;
  every?: number;
  fn: () => void;
  stopped: boolean;
}

/** どの g.add.〇〇 にも書ける項目 */
interface CommonOptions {
  x?: number;
  y?: number;
  layer?: number;
  hitbox?: HitboxInput;
  solid?: boolean;
  blocked?: boolean;
  gravity?: number;
  bounce?: number;
  drag?: number;
  spin?: number;
  maxSpeed?: number;
}

interface PointerState {
  x: number;
  y: number;
  isDown: boolean;
  pressed: boolean;
}

/** 効かない操作をこれだけ押したら、制作ページに知らせる（1〜2回は押しまちがいとみなす） */
const BLOCKED_PRESSES = 3;

/** タイトル画面の背景の絵の名前 */
const TITLE_KEY = "__gg-title";

/**
 * サムネイルをぼかした小さな絵。画面いっぱいに引きのばして使う。
 * Safari では canvas の filter が使えないので、まわりの点との平均を自分で計算する
 */
function blurred(image: HTMLImageElement): HTMLCanvasElement {
  const width = 160;
  const height = 90;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0, width, height);
  const picture = context.getImageData(0, 0, width, height);
  const { data } = picture;
  /** step は次の点までの間、length は1列の点の数 */
  const smooth = (start: number, step: number, length: number) => {
    const line = Array.from({ length }, (_, i) => data[start + i * step]);
    for (let i = 0; i < length; i++) {
      let sum = 0;
      for (let d = -3; d <= 3; d++) sum += line[Math.max(0, Math.min(length - 1, i + d))];
      data[start + i * step] = Math.round(sum / 7);
    }
  };
  // 1回だと四角い跡が残るので、2回くり返す
  for (let pass = 0; pass < 2; pass++) {
    for (let color = 0; color < 3; color++) {
      for (let y = 0; y < height; y++) smooth(y * width * 4 + color, 4, width);
      for (let x = 0; x < width; x++) smooth(x * 4 + color, width * 4, height);
    }
  }
  context.putImageData(picture, 0, 0);
  return canvas;
}

export class GGScene extends Phaser.Scene {
  private def!: GameDefinition;
  private phase: Phase = "title";
  private phaseTime = 0;
  private objects: GGObject[] = [];
  private timers: Timer[] = [];
  private elapsed = 0;
  private timeLimit = DEFAULT_TIME_LIMIT;
  private result: GameResult | null = null;
  /** 制限時間で終わった */
  private timeUp = false;
  private keys = {} as Record<ButtonName, Phaser.Input.Keyboard.Key[]>;
  private down = {} as Record<ButtonName, boolean>;
  private pressedNow = {} as Record<ButtonName, boolean>;
  private pointer: PointerState = { x: 0, y: 0, isDown: false, pressed: false };
  private pointerClicked = false;
  /** ヒットストップの残り（秒） */
  private hitStopLeft = 0;
  /** ヒットストップの間に押した操作。動き出したときに作品に渡す */
  private heldPresses = new Set<ButtonName | "pointer">();
  /**
   * 作品に見せる pointer。マウスを使わない作品では、画面のまん中から動かない。
   * スマホでは指を離している間の位置が分からないので、マウスでも、押していない間は位置を変えない
   */
  private gamePointer = this.buildPointer();
  private allowed: ReadonlySet<ControlInput> = new Set();
  /** 作品のコードが見た操作 */
  private usedInputs = new Set<ControlInput>();
  private blockedPresses = new Map<ControlInput, number>();
  private ui: Phaser.GameObjects.GameObject[] = [];
  private timeBar?: Phaser.GameObjects.Rectangle;
  /** 終わったときに、少しずつ暗くする幕 */
  private endDim?: Phaser.GameObjects.Rectangle;
  private countdownShown = -1;
  /** 結果の画面で、もう出した星の数 */
  private starsShown = 0;
  private starsY = 390;
  private api!: ReturnType<GGScene["buildApi"]>;
  private debugView?: DebugView;
  /** 直前の記録（制作ページだけ） */
  private log: PlayLog | null = null;

  constructor() {
    super("gg");
  }

  create() {
    this.def = runtime.definition!;
    this.timeLimit = clampTimeLimit(this.def.timeLimit);
    this.allowed = controlInputs(this.def.controls);
    this.usedInputs.clear();
    Object.assign(this.gamePointer, { x: WIDTH / 2, y: HEIGHT / 2 });
    this.objects = [];
    this.timers = [];
    this.elapsed = 0;
    this.hitStopLeft = 0;
    this.heldPresses.clear();
    this.log = runtime.log ? new PlayLog() : null;
    this.result = null;
    this.timeUp = false;
    this.ui = [];
    this.timeBar = undefined;
    this.countdownShown = -1;
    this.cameras.main.setBackgroundColor(toCssColor(this.def.background, "#101820"));
    for (const [name, img] of runtime.images) {
      if (!this.textures.exists(name)) this.textures.addImage(name, img);
    }

    const kb = this.input.keyboard!;
    for (const name of BUTTON_NAMES) {
      this.keys[name] = KEY_MAP[name].map((k) => kb.addKey(k, true));
      this.down[name] = false;
      this.pressedNow[name] = false;
    }
    this.input.on("pointerdown", () => {
      this.pointerClicked = true;
    });

    this.api = this.buildApi();
    this.debugView = undefined;
    runtime.snapshot = () => ({
      phase: this.phase,
      time: Math.round(this.elapsed * 10) / 10,
      objects: describeObjects(this, this.objects),
    });

    runtime.playRecord = () =>
      this.log && (this.phase === "play" || this.phase === "ending")
        ? { ...this.log.record(), objects: describeObjects(this, this.objects) }
        : null;
    runtime.takeShot = (into) => this.takeShot(into);
    runtime.redrawTitle = () => this.redrawTitle();

    if (runtime.skipTitleOnce) {
      runtime.skipTitleOnce = false;
      this.startCountdown();
    } else if (runtime.mode === "studio") {
      // 文化祭では、文化祭プレイヤーの準備画面がタイトル画面を兼ねる
      this.showTitle();
    }
  }

  update(_time: number, deltaMs: number) {
    // speed は起動テストの倍速（ふつうは 1）。タイトル・制限時間・g.wait なども同じ速さで進む
    const dt = Math.min(deltaMs / 1000, 1 / 20) * runtime.speed;
    this.phaseTime += dt;
    this.readInput();

    switch (this.phase) {
      case "title":
        if (
          runtime.mode === "festival"
            ? runtime.startRequested
            : this.pressedNow.space || this.pointer.pressed
        )
          this.startCountdown();
        break;
      case "countdown":
        this.updateCountdown();
        break;
      case "play":
        this.updatePlay(dt);
        break;
      case "ending":
        this.endDim?.setAlpha(Math.min(1, this.phaseTime / ENDING_SEC));
        if (this.phaseTime > ENDING_SEC) this.showResult();
        break;
      case "result":
        this.updateResult();
        break;
      case "error":
        break;
    }
    this.updateDebug();
  }

  // ---------- 入力 ----------
  private readInput() {
    for (const name of BUTTON_NAMES) {
      const tapped = Boolean(runtime.touch?.pressed.has(name));
      const isDown =
        tapped || Boolean(runtime.touch?.down.has(name)) || this.keys[name].some((k) => k.isDown);
      this.pressedNow[name] = tapped || (isDown && !this.down[name]);
      this.down[name] = isDown;
    }
    runtime.touch?.pressed.clear();
    const p = this.input.activePointer;
    this.pointer.x = p.worldX;
    this.pointer.y = p.worldY;
    this.pointer.isDown = p.isDown;
    this.pointer.pressed = this.pointerClicked;
    this.pointerClicked = false;
    if (this.mouseAllowed() && (this.pointer.isDown || this.pointer.pressed)) {
      this.gamePointer.x = this.pointer.x;
      this.gamePointer.y = this.pointer.y;
    }
    if (runtime.mode === "studio" && this.phase === "play") this.countBlocked();
    if (this.log && this.phase === "play") this.logInput(this.log);
  }

  private mouseAllowed() {
    return this.allowed.has("click") || this.allowed.has("drag");
  }

  private buildPointer(): PointerState {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const scene = this;
    return {
      x: WIDTH / 2,
      y: HEIGHT / 2,
      get isDown() {
        scene.usedInputs.add("drag");
        return scene.allowed.has("drag") && scene.pointer.isDown;
      },
      // ドラッグの始まり（つかむ瞬間）にも使うので、drag だけの作品でも効く
      get pressed() {
        return scene.mouseAllowed() && scene.pointer.pressed;
      },
    };
  }

  /** controls にない操作を何度も押していたら、制作ページに知らせる。操作ごとに1回だけ */
  private countBlocked() {
    const pressed = new Set(BUTTON_NAMES.filter((n) => this.pressedNow[n]).map(inputOfButton));
    if (this.pointer.pressed) {
      // クリックだけの作品で長押ししても困らないので、ドラッグは、コードが使おうとしているときだけ数える
      if (this.usedInputs.has("drag")) pressed.add("drag");
      else if (!this.mouseAllowed()) pressed.add("click");
    }
    for (const input of pressed) {
      if (this.allowed.has(input)) continue;
      const count = (this.blockedPresses.get(input) ?? 0) + 1;
      this.blockedPresses.set(input, count);
      if (count !== BLOCKED_PRESSES) continue;
      const used = this.usedInputs.has(input);
      runtime.post({ source: "gg", type: "blocked-input", input, used });
    }
  }

  private logInput(log: PlayLog) {
    for (const name of BUTTON_NAMES)
      if (this.pressedNow[name]) log.add(`${BUTTON_LABELS[name]}を押した`);
    if (this.pointer.pressed && this.mouseAllowed()) {
      const { x, y } = this.pointer;
      log.add(`画面を押した 位置(${Math.round(x)}, ${Math.round(y)})`);
    }
  }

  /** 止めているあいだは、記録の実際の時間に数えない */
  skipPause() {
    this.log?.skipPause();
  }

  /** 音を鳴らす前に残す。name はコードに書いてある名前、found はその音があるか */
  private logSound(kind: string, name: string, found: boolean) {
    this.log?.add(`${kind}「${name}」${found ? "を鳴らした" : "（鳴っていない）"}`);
    // 「無音」を選んだ素材（代わりが null）は、わざと鳴らしていない
    if (!found && this.def.standIns?.[name] !== null)
      this.log?.notice(`${kind}「${name}」は、その名前の音がないので鳴っていません`);
  }

  /** 作品のコードがボタンを見たとき。controls にない操作なら、いつも押されていないことにする */
  private button(name: string, state: Record<ButtonName, boolean>) {
    const button = buttonName(name);
    const input = inputOfButton(button);
    this.usedInputs.add(input);
    return this.allowed.has(input) && state[button];
  }

  // ---------- 画面の流れ ----------
  private setPhase(phase: Phase) {
    this.phase = phase;
    this.phaseTime = 0;
  }

  private clearUi() {
    for (const o of this.ui) o.destroy();
    this.ui = [];
  }

  private uiText(x: number, y: number, text: string, size: number, color = "#ffffff") {
    const t = this.add
      .text(x, y, text, {
        fontFamily: FONT,
        fontSize: `${size}px`,
        color,
        align: "center",
        fontStyle: "bold",
        stroke: "#000000",
        strokeThickness: Math.max(2, Math.round(size / 10)),
        wordWrap: { width: WIDTH - 140, useAdvancedWrap: true },
      })
      .setOrigin(0.5)
      .setDepth(UI_DEPTH + 1)
      .setResolution(2);
    this.ui.push(t);
    return t;
  }

  /** 大きな見出し（作品の名前・カウントダウン・結果） */
  private uiHeading(x: number, y: number, text: string, size: number, color = "#ffffff") {
    return this.uiText(x, y, text, size, color).setFontFamily(`"${HEADING_FONT}", ${FONT}`);
  }

  /** 出てくるときに弾ませる。from は最初の大きさ */
  private popIn(target: Phaser.GameObjects.Text, from: number) {
    if (REDUCED_MOTION) return;
    this.tweens.add({
      targets: target,
      scale: { from, to: 1 },
      duration: 260,
      ease: "Back.easeOut",
    });
  }

  private uiDim(alpha = 0.7) {
    const r = this.add
      .rectangle(WIDTH / 2, HEIGHT / 2, WIDTH, HEIGHT, 0x000000, alpha)
      .setDepth(UI_DEPTH);
    this.ui.push(r);
    return r;
  }

  /**
   * タイトル画面の絵: ぼかして暗くしたサムネイルの上に、そのままのサムネイルを小さく出す。なければ決まった2色のグラデーション。
   * 絵を重ねると描画の遅い PC でコマ数が大きく落ちるので、先に1枚の絵にしておく
   */
  private titleBackground() {
    const key = TITLE_KEY;
    if (!this.textures.exists(key)) {
      const texture = this.textures.createCanvas(key, WIDTH, HEIGHT);
      if (!texture) return;
      const { context } = texture;
      if (runtime.cover) {
        context.drawImage(blurred(runtime.cover), 0, 0, WIDTH, HEIGHT);
        context.fillStyle = "rgb(8 16 30 / 72%)";
        context.fillRect(0, 0, WIDTH, HEIGHT);
        const { x, y, width, height } = TITLE_SHOT;
        context.beginPath();
        context.roundRect(x - 4, y - 4, width + 8, height + 8, 18);
        context.fillStyle = "#ffffff";
        context.fill();
        context.beginPath();
        context.roundRect(x, y, width, height, 14);
        context.clip();
        context.drawImage(runtime.cover, x, y, width, height);
      } else {
        const gradient = context.createLinearGradient(0, 0, 0, HEIGHT);
        TITLE_COLORS.forEach((color, i) => gradient.addColorStop(i, color));
        context.fillStyle = gradient;
        context.fillRect(0, 0, WIDTH, HEIGHT);
        context.fillStyle = "rgb(0 0 0 / 30%)";
        context.fillRect(0, 0, WIDTH, HEIGHT);
      }
      texture.refresh();
    }
    this.ui.push(this.add.image(WIDTH / 2, HEIGHT / 2, key).setDepth(UI_DEPTH));
  }

  /** 文字の後ろに、角の丸い札を敷く */
  private uiPill(text: Phaser.GameObjects.Text, padX: number, padY: number, color: string) {
    const { x, y, width, height } = text.setStroke(INK, 0).getBounds();
    const pill = this.add.graphics().setDepth(UI_DEPTH);
    const h = height + padY * 2;
    pill.fillStyle(toColorNumber(color));
    pill.fillRoundedRect(x - padX, y - padY, width + padX * 2, h, h / 2);
    this.ui.push(pill);
  }

  /** 上に名前、左にゲーム画面、右に説明と操作。配置は title-screen.ts で決め、制作ページの見本（ThumbTab.tsx）と同じにする */
  private showTitle() {
    this.setPhase("title");
    this.titleBackground();
    const { layout, controls } = runtime.title!;
    const { name, x, authorX, description } = layout;
    // ふちが太いので、はしが切れないように余白を付ける
    this.uiHeading(WIDTH / 2, 100, name.text, name.size)
      .setStroke(INK, 14)
      .setPadding(10);
    if (description.text) {
      const text = this.uiText(x, description.y, description.text, description.size);
      text.setOrigin(0, 0.5).setAlign("left");
      // 書体で行の高さが違うので、見本と同じ高さになるように行の間をあける
      const { fontSize } = text.getTextMetrics();
      text.setLineSpacing(description.size * LINE_HEIGHT - fontSize - text.style.strokeThickness);
    }
    if (controls) {
      const key = "__gg-controls";
      if (!this.textures.exists(key)) this.textures.addImage(key, controls);
      const { y, width, height } = layout.controls;
      const image = this.add
        .image(x, y, key)
        .setOrigin(0)
        .setDepth(UI_DEPTH + 1);
      this.ui.push(image.setDisplaySize(width, height));
    }
    const author = this.uiText(authorX, 576, `作: ${runtime.meta.author}`, 22, "#cfd8dc");
    author.setOrigin(0, 0.5);
    const start = this.uiText(WIDTH / 2, 647, `${startAction()}でスタート`, 32, INK);
    this.uiPill(start, 34, 12, "#ffd54f");
  }

  /** サムネイルが替わったとき。タイトル画面を出していれば、すぐ描き直す */
  private redrawTitle() {
    const shown = this.phase === "title" && this.ui.length > 0;
    if (shown) this.clearUi();
    this.textures.remove(TITLE_KEY);
    if (shown) this.showTitle();
  }

  private startCountdown() {
    this.clearUi();
    this.setPhase("countdown");
    // setup を先に呼び、カウントダウン中もゲーム画面が見えるようにする
    this.safely(() => this.def.setup?.call(this.def, this.api));
  }

  private updateCountdown() {
    if (this.phase !== "countdown") return;
    const n = 3 - Math.floor(this.phaseTime / 0.6);
    if (n !== this.countdownShown) {
      this.countdownShown = n;
      this.clearUi();
      if (n > 0) {
        this.popIn(this.uiHeading(WIDTH / 2, HEIGHT / 2, String(n), 180, "#ffd54f"), 1.6);
        playSound("countdown");
      } else {
        this.popIn(this.uiHeading(WIDTH / 2, HEIGHT / 2, "スタート！", 120, "#ffd54f"), 0.5);
        playSound("start");
        this.startPlay();
      }
    }
  }

  private startPlay() {
    this.setPhase("play");
    if (runtime.mode === "studio") runtime.post({ source: "gg", type: "start" });
    this.timeBar = this.add.rectangle(0, 0, WIDTH, 10, 0x4fc3f7).setOrigin(0, 0).setDepth(UI_DEPTH);
    // 「スタート！」は少しだけ残して消す
    const startText = this.ui[this.ui.length - 1];
    this.time.delayedCall(500, () => startText?.destroy());
  }

  private updateDebug() {
    if (runtime.debug) {
      this.debugView ??= new DebugView(this, UI_DEPTH - 1);
      this.debugView.draw(this.objects, runtime.debug === "only");
    } else {
      this.debugView?.clear();
    }
  }

  private updatePlay(dt: number) {
    if (this.phase !== "play") return;
    this.log?.tick(this.elapsed);
    if (this.hitStopLeft > 0) {
      this.keepStopped(dt);
      return;
    }
    this.releasePresses();
    this.safely(() => this.def.update?.call(this.def, this.api, dt));
    if (this.phase !== "play") return;

    // update の中でヒットストップが始まったら、物はその場で止める
    if (this.hitStopLeft <= 0) stepPhysics(this.objects, dt);
    if (this.log) {
      for (const o of this.objects) if (!o.alive) this.log.add(`${o._label()} が消えた`);
    }
    this.objects = this.objects.filter((o) => o.alive);
    this.log?.watch(() => describeObjects(this, this.objects));

    this.elapsed += dt;
    this.runTimers();
    if (this.phase !== "play") return;

    if (this.drawTimeBar() <= 0) {
      this.timeUp = true;
      this.log?.add("制限時間になった");
      if (this.def.onTimeUp) {
        this.safely(() => this.def.onTimeUp!.call(this.def, this.api));
      }
      // onTimeUp で end されなかった場合は失敗扱い
      if (this.phase === "play") this.end({ cleared: false, stars: 0 });
    }
  }

  /** 残り時間の棒を描き、残りの秒数を返す */
  private drawTimeBar(): number {
    const left = Math.max(0, this.timeLimit - this.elapsed);
    if (this.timeBar) {
      this.timeBar.width = (WIDTH * left) / this.timeLimit;
      this.timeBar.fillColor = left < 5 ? 0xff5252 : 0x4fc3f7;
      // 残り5秒は、1秒に2回点滅させる
      this.timeBar.alpha = left < 5 && left % 0.5 < 0.2 && !REDUCED_MOTION ? 0.25 : 1;
    }
    return left;
  }

  /**
   * ヒットストップの間。物・update・g.wait を止める。
   * 残り時間だけは進める。何度も呼ぶ作品でも、文化祭の1回が制限時間より長くならないように
   */
  private keepStopped(dt: number) {
    for (const name of BUTTON_NAMES) if (this.pressedNow[name]) this.heldPresses.add(name);
    if (this.pointer.pressed) this.heldPresses.add("pointer");
    this.hitStopLeft -= dt;
    this.elapsed += dt;
    this.drawTimeBar();
  }

  /** ヒットストップの間に押した操作を、今押したことにする（連打の作品で、押したのに効かないことがないように） */
  private releasePresses() {
    for (const name of this.heldPresses) {
      if (name === "pointer") this.pointer.pressed = true;
      else this.pressedNow[name] = true;
    }
    this.heldPresses.clear();
  }

  private runTimers() {
    for (const t of this.timers) {
      if (t.stopped || this.elapsed < t.at) continue;
      this.safely(t.fn);
      if (this.phase !== "play") return;
      if (t.every) {
        t.at += t.every;
      } else {
        t.stopped = true;
      }
    }
    this.timers = this.timers.filter((t) => !t.stopped);
  }

  private end(result: Partial<GameResult> | undefined) {
    if (this.phase !== "play" && this.phase !== "countdown") return;
    const cleared = Boolean(result?.cleared);
    const rawStars = result?.stars ?? (cleared ? 1 : 0);
    const stars = Math.max(0, Math.min(3, Math.round(Number(rawStars) || 0)));
    this.result = {
      cleared,
      stars,
      heading: resultText(result?.heading, RESULT_TEXT_MAX.heading),
      score: resultText(result?.score, RESULT_TEXT_MAX.score),
      message: resultText(result?.message, RESULT_TEXT_MAX.message),
    };
    stopMusic();
    this.log?.add(`ゲームが終わった（${cleared ? "クリア" : "失敗"}・星${stars}）`);
    this.setPhase("ending");
    this.showHeading();
    runtime.playEnded?.();
  }

  /**
   * 終わった瞬間に、音と見出しを出す。物は止まり曲も消えるので、何も出ない間があると、固まったように見える。
   * 画面は少しずつ暗くして、終わったときの絵も見えるようにする
   */
  private showHeading() {
    const r = this.result!;
    this.clearUi();
    playSound(r.cleared ? "clear" : "fail");
    this.endDim = this.uiDim(0.75).setAlpha(0);
    const heading = this.uiHeading(
      WIDTH / 2,
      // 点数や一言があるときは、上につめて場所をあける
      r.score || r.message ? 160 : 220,
      r.heading || (r.cleared ? "クリア！" : "ざんねん…"),
      110,
      r.cleared ? "#ffd54f" : "#90caf9",
    );
    fitOneLine(heading, 110);
    this.popIn(heading, r.cleared ? 0.5 : 1.3);
  }

  private showResult() {
    const r = this.result!;
    this.setPhase("result");
    const more = Boolean(r.score || r.message);
    this.starsY = more ? 320 : 390;
    if (r.score) fitOneLine(this.uiHeading(WIDTH / 2, 450, String(r.score), 72), 72);
    if (r.message)
      fitOneLine(this.uiText(WIDTH / 2, r.score ? 535 : 460, r.message, 40, "#ffe9a8"), 40);
    this.starsShown = 0;
    for (let i = 0; i < 3; i++) this.uiStar(i, "#455a64");
    if (runtime.mode === "studio")
      this.uiText(WIDTH / 2, more ? 630 : 560, `${startAction()}でもう一度`, 32, "#ffffff");
    runtime.post({
      source: "gg",
      type: "result",
      title: runtime.meta.title,
      author: runtime.meta.author,
      cleared: r.cleared,
      stars: r.stars,
      timeUp: this.timeUp,
    });
  }

  private uiStar(i: number, color: string) {
    return this.uiText(WIDTH / 2 + (i - 1) * 140, this.starsY, "★", 120, color);
  }

  /** 取った星を1つずつ出す。3つそろったら紙吹雪 */
  private updateStars() {
    const { stars } = this.result!;
    if (this.starsShown >= stars) return;
    if (this.phaseTime < FIRST_STAR_SEC + NEXT_STAR_SEC * this.starsShown) return;
    this.popIn(this.uiStar(this.starsShown, "#ffd54f"), 0);
    playSound("coin");
    this.starsShown += 1;
    if (this.starsShown === 3) this.confetti();
  }

  /** 紙吹雪: 画面の上から落ちて消える */
  private confetti() {
    if (REDUCED_MOTION) return;
    for (let i = 0; i < 50; i++) {
      const color = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
      const paper = this.add
        .rectangle(Math.random() * WIDTH, -20 - Math.random() * 120, 12, 20, color)
        .setDepth(UI_DEPTH + 2)
        .setAngle(Math.random() * 360);
      this.ui.push(paper);
      this.tweens.add({
        targets: paper,
        x: paper.x + (Math.random() - 0.5) * 240,
        y: HEIGHT + 40,
        angle: paper.angle + (Math.random() - 0.5) * 1080,
        duration: 1000 + Math.random() * 600,
        onComplete: () => paper.destroy(),
      });
    }
  }

  private updateResult() {
    this.updateStars();
    if (runtime.mode !== "studio" || this.phaseTime < 0.8) return;
    if (this.pressedNow.space || this.pointer.pressed) {
      runtime.skipTitleOnce = true;
      this.scene.restart();
    }
  }

  // ---------- サムネイルを撮る ----------
  /** 撮る側（capture.ts）が見る様子 */
  progress() {
    return { phase: this.phase, elapsed: this.elapsed };
  }

  /**
   * 今の場面を、サムネイルの大きさの絵にする。into があれば、そこに描く。時間の棒・「スタート！」・当たり判定の枠は写さない。
   * オリジナル素材は公開できないことがあるので、提出した作品と同じ代わりの絵に替えて撮る
   */
  private takeShot(into?: HTMLCanvasElement): HTMLCanvasElement | null {
    if (this.phase !== "play") return null;
    this.debugView?.clear();
    const undo: (() => void)[] = [];
    for (const o of [this.timeBar, ...this.ui] as (Phaser.GameObjects.Text | undefined)[]) {
      if (!o?.active || !o.visible) continue;
      o.setVisible(false);
      undo.push(() => o.setVisible(true));
    }
    // 画面全体が光っている最中（g.flash）は、光を消して撮る
    const flash = this.cameras.main.flashEffect as { isRunning: boolean };
    if (flash.isRunning) {
      flash.isRunning = false;
      undo.push(() => (flash.isRunning = true));
    }
    for (const o of this.objects) {
      const image = o.alive ? o._image() : null;
      if (!image) continue;
      const name = image.texture.key;
      if (!OWN_ID_RE.test(name)) continue;
      const { displayWidth, displayHeight, scaleX, scaleY } = image;
      image.setTexture(this.standInTexture(name, displayWidth, displayHeight));
      image.setDisplaySize(displayWidth, displayHeight);
      // 左右・上下の反転（倍率がマイナス）はそのまま
      image.setScale(image.scaleX * Math.sign(scaleX || 1), image.scaleY * Math.sign(scaleY || 1));
      undo.push(() => image.setTexture(name).setScale(scaleX, scaleY));
    }
    try {
      const renderer = this.game.renderer;
      renderer.preRender();
      this.game.scene.render(renderer);
      renderer.postRender();
      const canvas = into ?? document.createElement("canvas");
      canvas.width = COVER_WIDTH;
      canvas.height = COVER_HEIGHT;
      const context = canvas.getContext("2d");
      if (!context) return null;
      context.drawImage(this.game.canvas, 0, 0, COVER_WIDTH, COVER_HEIGHT);
      return canvas;
    } finally {
      for (const fn of undo) fn();
    }
  }

  // ---------- エラー ----------
  private safely(fn: () => void) {
    if (this.phase === "error") return;
    try {
      fn();
    } catch (err) {
      this.fail(err);
    }
  }

  /** 1色の画像（代わりの色を、画像と同じように扱うため） */
  private colorTexture(color: string): string {
    const key = `__gg-color-${color.toLowerCase()}`;
    if (!this.textures.exists(key)) {
      const texture = this.textures.createCanvas(key, 4, 4);
      if (texture) {
        texture.context.fillStyle = color;
        texture.context.fillRect(0, 0, 4, 4);
        texture.refresh();
      }
    }
    return key;
  }

  /** 絵文字の画像。w と h の比に合わせて作り、引きのばしても形がゆがまないようにする */
  private emojiTexture(emoji: string, w: number, h: number): string {
    const long = 256;
    const scale = long / Math.max(w, h, 1);
    const cw = Math.max(1, Math.round(w * scale));
    const ch = Math.max(1, Math.round(h * scale));
    const key = `__gg-emoji-${emoji}-${cw}x${ch}`;
    if (!this.textures.exists(key)) {
      const texture = this.textures.createCanvas(key, cw, ch);
      if (texture) {
        const { context } = texture;
        context.font = `${Math.min(cw, ch) * 0.8}px ${EMOJI_FONT}`;
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.fillText(emoji, cw / 2, ch / 2 + Math.min(cw, ch) * 0.05);
        texture.refresh();
      }
    }
    return key;
  }

  /** 作品の standIns に書いてある、代わりの素材（ID・色・絵文字）。なければそのまま返す */
  private standIn(name: string): string {
    const map = this.def.standIns;
    const id = map && Object.hasOwn(map, name) ? map[name] : name;
    return typeof id === "string" ? id : name;
  }

  /** オリジナル画像の代わりの絵: 素材があればその ID、なければ色か絵文字から作った画像 */
  private standInTexture(name: string, w: number, h: number): string {
    const to = this.standIn(name);
    if (to !== name && this.textures.exists(to)) return to;
    const genre = OWN_ID_RE.exec(name)?.[1] as "icon" | "bg";
    return genre === "icon" && EMOJI_RE.test(to)
      ? this.emojiTexture(to, w, h)
      : this.colorTexture(COLOR_RE.test(to) ? to : DEFAULT_COLOR[genre]);
  }

  private fail(err: unknown) {
    this.setPhase("error");
    stopMusic();
    const message = errorMessageOf(err);
    const { line, column } = findGameLine(err);
    console.error(err);
    if (runtime.mode === "festival") {
      this.clearUi();
      this.uiDim(0.85);
      this.uiText(WIDTH / 2, HEIGHT / 2, "エラーが起きたので\nこのゲームはスキップします", 56);
      runtime.post({
        source: "gg",
        type: "error",
        title: runtime.meta.title,
        author: runtime.meta.author,
        message,
      });
    } else {
      this.scene.pause();
      runtime.post({
        source: "gg",
        type: "error",
        title: runtime.meta.title,
        author: runtime.meta.author,
        message,
        line,
        code: 500,
      });
      showErrorOverlay(
        {
          title: "ゲームの実行中にエラーが起きました",
          message,
          line,
          column,
          hint: hintFor(message),
        },
        500,
      );
    }
  }

  // ---------- 生徒に見せるAPI（g） ----------
  private buildApi() {
    // g の各関数から scene を参照するため（g は生徒のコードに渡す普通のオブジェクト）
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const scene = this;
    const track = (o: GGObject, opts: CommonOptions) => {
      scene.objects.push(o);
      if (opts.hitbox !== undefined) o.hitbox = opts.hitbox;
      if (opts.solid !== undefined) o.solid = opts.solid;
      if (opts.blocked !== undefined) o.blocked = opts.blocked;
      for (const key of ["gravity", "bounce", "drag", "spin", "maxSpeed"] as const) {
        const value = opts[key];
        if (value !== undefined) o[key] = value;
      }
      // 重なり順。書かなければ 0（説明書では必ず書くようAIに頼んでいる）
      if (typeof opts.layer === "number" && Number.isFinite(opts.layer)) o.layer = opts.layer;
      scene.log?.add(
        `${o._label()} を作った 位置(${Math.round(o.x)}, ${Math.round(o.y)}) layer ${o.layer}`,
      );
      return o;
    };
    const num = (v: unknown, fallback: number) =>
      typeof v === "number" && Number.isFinite(v) ? v : fallback;

    const pointer = this.gamePointer;

    const api = {
      width: WIDTH,
      height: HEIGHT,
      get time() {
        return scene.elapsed;
      },
      get timeLeft() {
        return Math.max(0, scene.timeLimit - scene.elapsed);
      },
      add: {
        box(
          o: CommonOptions & {
            w?: number;
            h?: number;
            color?: string | number;
          } = {},
        ) {
          const color = o.color ?? "white";
          const shape = scene.add.rectangle(
            num(o.x, WIDTH / 2),
            num(o.y, HEIGHT / 2),
            num(o.w, 50),
            num(o.h, 50),
            toColorNumber(color),
          );
          return track(new GGObject("box", shape, color), o);
        },
        circle(
          o: CommonOptions & {
            r?: number;
            color?: string | number;
          } = {},
        ) {
          const color = o.color ?? "white";
          const shape = scene.add.circle(
            num(o.x, WIDTH / 2),
            num(o.y, HEIGHT / 2),
            num(o.r, 25),
            toColorNumber(color),
          );
          return track(new GGObject("circle", shape, color), o);
        },
        text(
          o: CommonOptions & {
            text?: string | number;
            size?: number;
            color?: string;
          } = {},
        ) {
          const color = o.color ?? "white";
          const size = num(o.size, 32);
          const shape = scene.add
            .text(num(o.x, WIDTH / 2), num(o.y, HEIGHT / 2), String(o.text ?? ""), {
              fontFamily: FONT,
              fontSize: `${size}px`,
              color: toCssColor(color),
              fontStyle: "bold",
              align: "center",
              stroke: "#000000",
              strokeThickness: Math.max(2, Math.round(size / 12)),
            })
            .setOrigin(0.5)
            .setResolution(2);
          return track(new GGObject("text", shape, color), o);
        },
        emoji(
          o: CommonOptions & {
            emoji?: string;
            size?: number;
          } = {},
        ) {
          const size = num(o.size, 64);
          const shape = scene.add
            .text(num(o.x, WIDTH / 2), num(o.y, HEIGHT / 2), String(o.emoji ?? "😀"), {
              fontFamily: EMOJI_FONT,
              fontSize: `${size}px`,
              padding: { x: 4, y: 4 },
            })
            .setOrigin(0.5)
            .setResolution(2);
          return track(new GGObject("emoji", shape, "white"), o);
        },
        image(
          o: CommonOptions & {
            name?: string;
            w?: number;
            h?: number;
          } = {},
        ) {
          let name = String(o.name ?? "");
          // オリジナル素材は、ファイルがなければ（提出した作品など）代わりの素材・色・絵文字を出す
          const own = OWN_ID_RE.exec(name);
          if (own && !scene.textures.exists(name)) {
            const to = scene.standIn(name);
            if (scene.textures.exists(to)) name = to;
            else {
              const genre = own[1] as "icon" | "bg";
              const w = num(o.w, genre === "bg" ? WIDTH : num(o.h, 64));
              const h = num(o.h, genre === "bg" ? HEIGHT : w);
              const key = scene.standInTexture(name, w, h);
              const shape = scene.add.image(num(o.x, WIDTH / 2), num(o.y, HEIGHT / 2), key);
              shape.setDisplaySize(w, h);
              return track(new GGObject("image", shape, "white"), o);
            }
          }
          if (!scene.textures.exists(name)) {
            throw new Error(
              `素材ID「${name}」の画像が見つかりません。素材の一覧にある画像の素材IDに直してください（一覧は、開発エディタの「素材に関する依頼」で AI に送れます）。`,
            );
          }
          const shape = scene.add.image(num(o.x, WIDTH / 2), num(o.y, HEIGHT / 2), name);
          if (o.w !== undefined || o.h !== undefined) {
            const ratio = shape.height / shape.width;
            const w = num(o.w, num(o.h, shape.height) / ratio);
            const h = num(o.h, w * ratio);
            shape.setDisplaySize(w, h);
          }
          return track(new GGObject("image", shape, "white"), o);
        },
      },
      input: {
        isDown(name: ButtonName) {
          return scene.button(name, scene.down);
        },
        pressed(name: ButtonName) {
          return scene.button(name, scene.pressedNow);
        },
        get pointer() {
          if (!scene.mouseAllowed()) scene.usedInputs.add("click");
          return pointer;
        },
      },
      hit(a: GGObject, b: GGObject) {
        const yes = hit(a, b);
        if (yes) scene.log?.hit(a, b, () => `${a._label()} と ${b._label()} が当たった`);
        return yes;
      },
      touching(a: GGObject, b: GGObject) {
        return isTouching(a, b);
      },
      offscreen(o: GGObject, margin = 0) {
        if (!o || !o.alive) return true;
        return (
          o.x + o.w / 2 < -margin ||
          o.x - o.w / 2 > WIDTH + margin ||
          o.y + o.h / 2 < -margin ||
          o.y - o.h / 2 > HEIGHT + margin
        );
      },
      distance(a: { x: number; y: number }, b: { x: number; y: number }) {
        return Math.hypot(a.x - b.x, a.y - b.y);
      },
      moveToward(o: GGObject, target: { x: number; y: number }, speed: number) {
        const d = Math.hypot(target.x - o.x, target.y - o.y);
        if (d < 1) {
          o.vx = 0;
          o.vy = 0;
          return;
        }
        o.vx = ((target.x - o.x) / d) * speed;
        o.vy = ((target.y - o.y) / d) * speed;
      },
      random(min = 0, max = 1) {
        return min + Math.random() * (max - min);
      },
      randomInt(min: number, max: number) {
        return Math.floor(min + Math.random() * (max - min + 1));
      },
      pick<T>(list: T[]): T {
        return list[Math.floor(Math.random() * list.length)];
      },
      sound: {
        play(name: string, volume = 1) {
          const sound = hasSound(name) ? name : scene.standIn(name);
          scene.logSound("効果音", name, hasSound(sound) || hasBuiltin(sound));
          playSound(sound, volumeOf(volume, 1));
        },
      },
      music: {
        play(name: string, volume = 0.6) {
          const music = hasSound(name) ? name : scene.standIn(name);
          if (hasSound(music)) scene.log?.startMusic(`BGM「${name}」を鳴らし始めた`);
          else scene.logSound("BGM", name, false);
          playMusic(music, volumeOf(volume, 0.6), true);
        },
        stop() {
          stopMusic();
        },
      },
      shake(strength = 1) {
        scene.cameras.main.shake(200, 0.01 * strength);
      },
      flash(color: string | number = "white") {
        const c = toColorNumber(color);
        scene.cameras.main.flash(150, (c >> 16) & 255, (c >> 8) & 255, c & 255);
      },
      hitStop(seconds = HIT_STOP_SEC) {
        if (scene.phase !== "play") return;
        const sec = Math.min(HIT_STOP_MAX_SEC, num(seconds, HIT_STOP_SEC));
        scene.hitStopLeft = Math.max(scene.hitStopLeft, sec);
        scene.log?.add(`ヒットストップ ${sec}秒`);
      },
      setBackground(color: string | number) {
        scene.cameras.main.setBackgroundColor(toCssColor(color));
      },
      wait(seconds: number, fn: () => void) {
        const t: Timer = { at: scene.elapsed + num(seconds, 0), fn, stopped: false };
        scene.timers.push(t);
        return { stop: () => (t.stopped = true) };
      },
      every(seconds: number, fn: () => void) {
        const interval = Math.max(0.05, num(seconds, 1));
        const t: Timer = { at: scene.elapsed + interval, every: interval, fn, stopped: false };
        scene.timers.push(t);
        return { stop: () => (t.stopped = true) };
      },
      end(result?: Partial<GameResult>) {
        scene.end(result);
      },
    };
    return api;
  }
}

/** 音の大きさ（0〜1）。会場で急に大きな音が出ないように、1 より大きくはしない */
function volumeOf(given: unknown, fallback: number): number {
  const v = typeof given === "number" && Number.isFinite(given) ? given : fallback;
  return Math.max(0, Math.min(1, v));
}

/** 結果の画面に出す文字。1行にして、長すぎる分は切る。書いていなければ "" */
function resultText(given: unknown, max: number): string {
  if (typeof given !== "string" && typeof given !== "number") return "";
  const chars = [...String(given).replace(/\s+/g, " ").trim()];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
}

/** 画面の幅に1行で収まるまで、文字を小さくする */
function fitOneLine(text: Phaser.GameObjects.Text, size: number) {
  text.setWordWrapWidth(0);
  const max = WIDTH - 140;
  if (text.width > max) text.setFontSize(Math.floor((size * max) / text.width));
}

function buttonName(given: string): ButtonName {
  const name = OLD_NAMES[given] ?? given;
  if (!(BUTTON_NAMES as string[]).includes(name)) {
    throw new Error(
      `ボタン名「${given}」はありません。使えるのは up / down / left / right / space / shift です。`,
    );
  }
  return name as ButtonName;
}

export function clampTimeLimit(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : DEFAULT_TIME_LIMIT;
  return Math.max(5, Math.min(MAX_TIME_LIMIT, Math.round(n)));
}
