import { Application, Assets, Container, Graphics, Rectangle, Sprite, Text, TextStyle, Texture } from 'pixi.js';
import './style.css';

const W = 1280;
const H = 720;
const ASSET = `${import.meta.env.BASE_URL}assets/`;
const MAX_CHARGE_MS = 1450;
const GRAVITY = 820;
const BASE_SPEED = 58;
const MAX_SPEED = 125;
const SPEED_RAMP_DIST = 160;
const SPEED_BIAS = BASE_SPEED * SPEED_RAMP_DIST;
const CAP_CAMERA = (MAX_SPEED - BASE_SPEED) * SPEED_RAMP_DIST;
const DEFAULT_LANDING_Y = 445;
const HIT_RADIUS = 44;
const PERFECT_RADIUS = 19;
const MAGNET_RADIUS = 105;
const GIFT_MAX_DIM = 34;

const SLEIGH_X = 24;
const SLEIGH_BASE_Y = 42;
const SLEIGH_W = 410;
const SLEIGH_H = 231; // matches 1024x576 (16:9) animated WebP aspect ratio
// Derived from Santa's front hand inside the sleigh art (16:9)
const LAUNCH_X = Math.round(SLEIGH_X + 560 * (SLEIGH_W / 1344));
const LAUNCH_Y = Math.round(SLEIGH_BASE_Y + 360 * (SLEIGH_H / 756));
const SLEIGH_FRAME_W = 640;
const SLEIGH_FRAME_H = 360;
// Play 拿起禮物.webp at a brisker pace (~1.15s total instead of 3.0s)
const GRAB_PLAYBACK_SPEED = 2.6;

const backgroundMusic = new Audio(`${ASSET}背景音樂.mp3`);
backgroundMusic.loop = true;
backgroundMusic.volume = 0.5;
backgroundMusic.preload = 'none';

function playBackgroundMusic(restart = false) {
  if (restart) backgroundMusic.currentTime = 0;
  backgroundMusic.play().catch(() => {
    // Playback can be blocked until the next user interaction.
  });
}

// Houses framing: zoom in so only the upper half of each house is visible above the bottom edge.
const HOUSE_SCALE = 0.68;
const HOUSE_CROP_BOTTOM = 875;

const mount = document.querySelector('#game-mount');
const app = new Application();
await app.init({
  width: W,
  height: H,
  background: '#051533',
  antialias: true,
  autoDensity: true,
  resolution: Math.min(window.devicePixelRatio || 1, 2),
  resizeTo: mount,
  preference: 'webgl',
});
mount.appendChild(app.canvas);
app.canvas.setAttribute('aria-label', '極限煙囪投遞員遊戲畫面');

const root = new Container();
app.stage.addChild(root);

const skyLayer = new Container();
const housesLayer = new Container();
const snowLayer = new Graphics();
const markerLayer = new Container();
const effectsLayer = new Container();
const actorsLayer = new Container();
const aimLayer = new Graphics();
const giftsLayer = new Container();
const uiLayer = new Container();
root.addChild(skyLayer, housesLayer, snowLayer, markerLayer, effectsLayer, actorsLayer, aimLayer, giftsLayer, uiLayer);

// --- Sky Background (夜空.jpg with slow parallax) ---
const skyTexture = await Assets.load(`${ASSET}night-sky.jpg`);
const skyTiles = [new Sprite(skyTexture), new Sprite(skyTexture)];
for (const s of skyTiles) {
  s.width = W;
  s.height = H;
  skyLayer.addChild(s);
}

// --- Foreground Houses (房子.png, transparent sky, enlarged upper half) ---
const housesTexture = await Assets.load(`${ASSET}houses.png`);
const housesSrcW = housesTexture.width;
const housesSrcH = housesTexture.height;
const houseTileW = Math.round(housesSrcW * HOUSE_SCALE);
const houseSpriteH = Math.round(housesSrcH * HOUSE_SCALE);
const houseSpriteY = H - Math.round(HOUSE_CROP_BOTTOM * HOUSE_SCALE);
const houseTiles = [new Sprite(housesTexture), new Sprite(housesTexture)];
for (const s of houseTiles) {
  s.y = houseSpriteY;
  s.width = houseTileW;
  s.height = houseSpriteH;
  housesLayer.addChild(s);
}

// --- Sleigh Animated WebPs (ImageDecoder for frame-exact loop & play-once control) ---
const fallbackSleighTexture = await Assets.load(`${ASSET}santa-sleigh.png`);
const sleigh = new Sprite(fallbackSleighTexture);
sleigh.x = SLEIGH_X;
sleigh.y = SLEIGH_BASE_Y;
sleigh.width = SLEIGH_W;
sleigh.height = SLEIGH_H;

actorsLayer.addChild(sleigh);

async function loadAnimatedWebp(url) {
  if (typeof ImageDecoder === 'undefined') return null;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to fetch ${url}: ${response.status}`);
  const buffer = await response.arrayBuffer();
  const decoder = new ImageDecoder({ data: buffer, type: 'image/webp' });
  await decoder.tracks.ready;
  const frameCount = decoder.tracks.selectedTrack?.frameCount ?? 1;
  const frames = [];
  for (let i = 0; i < frameCount; i++) {
    const { image } = await decoder.decode({ frameIndex: i });
    const canvas = document.createElement('canvas');
    canvas.width = SLEIGH_FRAME_W;
    canvas.height = SLEIGH_FRAME_H;
    canvas.getContext('2d').drawImage(image, 0, 0, SLEIGH_FRAME_W, SLEIGH_FRAME_H);
    const duration = Math.max(0.03, image.duration ? image.duration / 1_000_000 : 0.2);
    image.close();
    frames.push({ texture: Texture.from(canvas), duration });
  }
  decoder.close();
  return frames;
}

const sleighAnim = {
  loop: [],
  grab: [],
  state: 'loop', // 'loop' | 'grab' | 'holding'
  index: 0,
  elapsed: 0,
  released: false,
};

function applySleighFrame() {
  const frames = sleighAnim.state === 'holding'
    ? sleighAnim.grab
    : sleighAnim[sleighAnim.state];
  if (!frames || frames.length === 0) return;
  const frame = frames[sleighAnim.index % frames.length];
  if (sleigh.texture !== frame.texture) {
    sleigh.texture = frame.texture;
    sleigh.width = SLEIGH_W;
    sleigh.height = SLEIGH_H;
  }
}

function playSleighLoop() {
  sleighAnim.state = 'loop';
  sleighAnim.index = 0;
  sleighAnim.elapsed = 0;
  applySleighFrame();
}

function playSleighGrabOnce() {
  if (sleighAnim.grab.length === 0) return;
  sleighAnim.released = false;
  sleighAnim.state = 'grab';
  sleighAnim.index = 0;
  sleighAnim.elapsed = 0;
  applySleighFrame();
}

function playSleighRelease() {
  sleighAnim.released = true;
  if (sleighAnim.state === 'holding') playSleighLoop();
}

function updateSleighAnim(dt) {
  if (sleighAnim.state === 'holding') return;
  const frames = sleighAnim[sleighAnim.state];
  if (!frames || frames.length === 0) return;
  const rate = sleighAnim.state === 'grab' ? GRAB_PLAYBACK_SPEED : 1;
  sleighAnim.elapsed += dt * rate;
  let frame = frames[sleighAnim.index];
  while (frame && sleighAnim.elapsed >= frame.duration) {
    sleighAnim.elapsed -= frame.duration;
    sleighAnim.index++;
    if (sleighAnim.index >= frames.length) {
      if (sleighAnim.state === 'grab') {
        if (sleighAnim.released) {
          playSleighLoop();
          return;
        }
        sleighAnim.index = frames.length - 1;
        sleighAnim.elapsed = 0;
        sleighAnim.state = 'holding';
        break;
      }
      sleighAnim.index = 0;
    }
    frame = sleighAnim[sleighAnim.state]?.[sleighAnim.index];
  }
  applySleighFrame();
}

try {
  const [loopFrames, grabFrames] = await Promise.all([
    loadAnimatedWebp(`${ASSET}雪橇循環動畫.webp`),
    loadAnimatedWebp(`${ASSET}拿起禮物.webp`),
  ]);
  if (loopFrames?.length) sleighAnim.loop = loopFrames;
  if (grabFrames?.length) sleighAnim.grab = grabFrames;
  playSleighLoop();
} catch (err) {
  console.warn('Animated WebP decode failed, keeping static sleigh fallback:', err);
}

// --- Gift Textures (all 5 boxes measured directly from holiday-gifts.png alpha bounds) ---
const giftSheet = await Assets.load(`${ASSET}holiday-gifts.png`);
const giftFrames = [
  [976, 284, 828, 896], // gold (primary)
  [210, 82, 592, 632],  // blue
  [218, 890, 504, 560], // red
  [2044, 888, 548, 556], // green
  [2022, 86, 544, 576], // purple
];
const giftTextures = giftFrames.map(
  ([x, y, w, h]) => new Texture({ source: giftSheet.source, frame: new Rectangle(x, y, w, h) }),
);

// Both images share a crop so the cat's feet stay aligned when its pose changes.
const [catNormalSheet, catHappySheet] = await Promise.all([
  Assets.load(`${ASSET}貓咪正常.png`),
  Assets.load(`${ASSET}貓咪開心.png`),
]);
const catTextures = [catNormalSheet, catHappySheet].map(
  (texture) => new Texture({ source: texture.source, frame: new Rectangle(480, 100, 510, 510) }),
);

// --- Chimney Anchors (pixel-calibrated directly on 房子.png 2752x1536) ---
const chimneySourceAnchors = [
  [661, 592],  // #1 Log cabin (left)
  [1492, 396], // #2 Two-story timber house (middle)
  [2442, 372], // #3 Stone cottage (right)
];
const chimneyXs = chimneySourceAnchors.map(([x]) => x * HOUSE_SCALE);
const chimneyYs = chimneySourceAnchors.map(([, y]) => H - (HOUSE_CROP_BOTTOM - y) * HOUSE_SCALE);

const TARGET_TILES = 4;
const TARGET_COUNT = chimneyXs.length * TARGET_TILES;
const TILE_SPAN = TARGET_TILES * houseTileW;

function pickKind(id) {
  if (id < 2) return 'plain';
  if (id % 11 === 5) return 'fake';
  if (id % 7 === 3) return 'fire';
  if (id % 5 === 2) return 'cat';
  return 'plain';
}

const targets = [];
const markerGraphics = [];
const catSprites = [];
let nextTargetId = 0;

for (let i = 0; i < TARGET_COUNT; i++) {
  const slot = i % chimneyXs.length;
  const tile = Math.floor(i / chimneyXs.length);
  const id = nextTargetId++;
  targets.push({
    worldX: chimneyXs[slot] + tile * houseTileW,
    y: chimneyYs[slot],
    kind: pickKind(id),
    id,
    delivered: false,
  });
  const g = new Graphics();
  markerLayer.addChild(g);
  markerGraphics.push(g);
  const cat = new Sprite(catTextures[0]);
  cat.anchor.set(0.5, 1);
  cat.width = 78;
  cat.height = 78;
  cat.visible = false;
  markerLayer.addChild(cat);
  catSprites.push(cat);
}

// --- Wind-Driven Falling Snow ---
const rng = (a, b) => a + Math.random() * (b - a);
const snowflakes = Array.from({ length: 140 }, () => {
  const depth = rng(0.35, 1.0);
  return {
    x: rng(0, W),
    y: rng(0, H),
    r: 0.9 + depth * 2.1,
    vy: 30 + depth * 52,
    windFactor: 16 + depth * 36,
    alpha: 0.25 + depth * 0.6,
    phase: rng(0, Math.PI * 2),
    sway: rng(6, 18),
  };
});

// --- Pooled Particle Graphics ---
const particleGraphics = new Graphics();
effectsLayer.addChild(particleGraphics);

// Reusable fever banner
const feverLabel = new Text({
  text: '',
  style: new TextStyle({
    fontFamily: 'Noto Sans TC, sans-serif',
    fontSize: 19,
    fontWeight: '900',
    fill: '#ffe783',
    stroke: { color: '#3f2e4f', width: 4 },
  }),
});
feverLabel.anchor.set(0.5);
feverLabel.x = 640;
feverLabel.y = 92;
feverLabel.visible = false;
uiLayer.addChild(feverLabel);

// --- Game State ---
let mode = 'title'; // 'title' | 'playing' | 'paused' | 'gameover'
let camera = 0;
let score = 0;
let combo = 0;
let maxCombo = 0;
let lives = 3;
let perfects = 0;
let fever = 0;
let speed = BASE_SPEED;
let wind = 1;
let windSign = 1;
let currentWindFactor = windSign * wind; // smoothly eased for snow drift
let time = 0;
let throwCooldown = 0;
let shake = 0;
let charging = false;
let chargeStart = 0;
let chargePower = 0;
let lastWindChange = 0;
let giftCursor = 0;

let gifts = [];
let particles = [];
let floaters = [];

// --- DOM Refs ---
const $score = document.querySelector('#score');
const $combo = document.querySelector('#combo');
const $wind = document.querySelector('#wind');
const $hearts = document.querySelector('#hearts');
const $level = document.querySelector('#level');
const overlay = document.querySelector('#overlay');
const playButton = document.querySelector('#play-button');
const secondaryButton = document.querySelector('#secondary-button');
const overlayTitle = document.querySelector('#overlay-title');
const overlayCopy = document.querySelector('#overlay-copy');
const chargeMeter = document.querySelector('#charge-meter');
const chargeFill = document.querySelector('#charge-fill');
const chargeLabel = document.querySelector('#charge-label');

function updateHud() {
  $score.textContent = String(score);
  $combo.textContent = `× ${combo}`;
  $hearts.textContent = Array.from({ length: 3 }, (_, i) => (i < lives ? '♥' : '♡')).join(' ');
  $level.textContent = String(1 + Math.floor(camera / 1800)).padStart(2, '0');
}

function windText() {
  $wind.textContent = `${windSign > 0 ? '順風' : '逆風'} · ${wind} 級`;
}

windText();
updateHud();

function isFireActive(t) {
  return t.kind === 'fire' && Math.sin(time * 2.8 + t.id * 1.1) > -0.15;
}

function puff(x, y, color = 0xffd67b, n = 12) {
  for (let i = 0; i < n; i++) {
    particles.push({
      x,
      y,
      vx: rng(-105, 105),
      vy: rng(-150, 20),
      life: rng(0.45, 0.9),
      max: 0.9,
      size: rng(2.2, 5.2),
      color,
    });
  }
}

function popup(text, x, y, color = '#ffe3a0') {
  const label = new Text({
    text,
    style: new TextStyle({
      fontFamily: 'Noto Sans TC, sans-serif',
      fontSize: 19,
      fontWeight: '900',
      fill: color,
      stroke: { color: '#1b2640', width: 4 },
    }),
  });
  label.anchor.set(0.5);
  label.x = Math.max(85, Math.min(W - 85, x));
  label.y = Math.max(55, y);
  uiLayer.addChild(label);
  floaters.push({ label, vy: -38, life: 1.15 });
}

function sound(freq = 650, duration = 0.13, type = 'sine', endFreq = null) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!sound.ctx) sound.ctx = new AudioCtx();
    if (sound.ctx.state === 'suspended') sound.ctx.resume().catch(() => {});
    const ctx = sound.ctx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(endFreq ?? freq * 1.45, ctx.currentTime + duration);
    gain.gain.setValueAtTime(0.055, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + duration);
  } catch {
    // Audio unavailable or blocked
  }
}

function clearEntities() {
  for (const g of gifts) {
    giftsLayer.removeChild(g.node);
    g.node.destroy({ children: true });
  }
  gifts = [];
  for (const f of floaters) {
    uiLayer.removeChild(f.label);
    f.label.destroy();
  }
  floaters = [];
  particles = [];
  particleGraphics.clear();
  aimLayer.clear();
}

function createGiftNode(textureIndex) {
  const node = new Container();
  const halo = new Graphics();
  halo.circle(0, 0, 19).fill({ color: 0xffd477, alpha: 0.28 });
  const sparkleLayer = new Container();
  const sparkles = Array.from({ length: 7 }, (_, i) => {
    const graphic = new Graphics();
    const radius = i % 3 === 0 ? 3.4 : 2.2;
    graphic.circle(0, 0, radius * 1.65).fill({ color: 0xffd76e, alpha: 0.24 });
    graphic.moveTo(-radius * 1.7, 0).lineTo(radius * 1.7, 0).stroke({
      color: i % 2 === 0 ? 0xfff3bd : 0xbdeeff,
      width: 1.1,
      alpha: 0.95,
    });
    graphic.moveTo(0, -radius * 1.7).lineTo(0, radius * 1.7).stroke({
      color: 0xffffff,
      width: 1,
      alpha: 0.9,
    });
    sparkleLayer.addChild(graphic);
    return { graphic, lag: 0.035 + i * 0.033, phase: i * 1.7 };
  });
  const item = new Sprite(giftTextures[textureIndex % giftTextures.length]);
  item.anchor.set(0.5);
  const tex = item.texture;
  const ratio = Math.min(GIFT_MAX_DIM / tex.width, GIFT_MAX_DIM / tex.height);
  item.width = tex.width * ratio;
  item.height = tex.height * ratio;
  node.addChild(halo, sparkleLayer, item);
  giftsLayer.addChild(node);
  return { node, halo, item, sparkles };
}

function cameraAfter(seconds) {
  if (camera >= CAP_CAMERA) return camera + MAX_SPEED * seconds;
  const toCap = SPEED_RAMP_DIST * Math.log((CAP_CAMERA + SPEED_BIAS) / (camera + SPEED_BIAS));
  return seconds <= toCap
    ? (camera + SPEED_BIAS) * Math.exp(seconds / SPEED_RAMP_DIST) - SPEED_BIAS
    : CAP_CAMERA + MAX_SPEED * (seconds - toCap);
}

function getShotPlan(power) {
  const p = Math.max(0, Math.min(1, power));
  const x = LAUNCH_X;
  const y = LAUNCH_Y;
  const flight = 0.7 + 0.65 * p;
  const range = 205 + 460 * p;
  const vx = range / flight + windSign * wind * 10;
  const landingX = x + vx * flight;
  const futureCamera = cameraAfter(flight);

  let target = null;
  let best = Infinity;
  for (const t of targets) {
    const sx = t.worldX - futureCamera;
    const d = Math.abs(sx - landingX);
    if (d < best) {
      best = d;
      target = t;
    }
  }

  const landingY = target && best < 220 ? target.y : DEFAULT_LANDING_Y;
  const vy = (landingY - y - 0.5 * GRAVITY * flight * flight) / flight;
  return { x, y, flight, vx, vy, gravity: GRAVITY, target, dist: best, landingX, landingY, futureCamera };
}

function spawnGift({ x, y, vx, vy, flight, target, magnet }) {
  const { node, halo, item, sparkles } = createGiftNode(giftCursor++);
  node.x = x;
  node.y = y;
  gifts.push({ x, y, vx, vy, gravity: GRAVITY, age: 0, flight, target, magnet, node, halo, item, sparkles });
}

function throwGift(power = 0) {
  if (mode !== 'playing' || throwCooldown > 0) return;
  const isFever = fever > 0;
  throwCooldown = isFever ? 0.14 : 0.18;
  const plan = getShotPlan(power);

  if (isFever) {
    const candidates = targets
      .filter((t) => t.kind !== 'fake' && t.worldX - plan.futureCamera > LAUNCH_X + 60 && t.worldX - plan.futureCamera < W - 40)
      .sort(
        (a, b) =>
          Math.abs(a.worldX - plan.futureCamera - plan.landingX) -
          Math.abs(b.worldX - plan.futureCamera - plan.landingX),
      )
      .slice(0, 3);

    if (candidates.length > 0) {
      candidates.forEach((t, i) => {
        const f = Math.max(0.62, plan.flight - i * 0.08);
        const futureCam = cameraAfter(f);
        const tx = t.worldX - futureCam;
        const vx = (tx - plan.x) / f;
        const vy = (t.y - plan.y - 0.5 * GRAVITY * f * f) / f;
        spawnGift({ x: plan.x + i * 6, y: plan.y - i * 2, vx, vy, flight: f, target: t, magnet: true });
      });
    } else {
      spawnGift({ ...plan, magnet: true });
    }
    fever--;
  } else {
    spawnGift({ ...plan, magnet: false });
  }

  sound(isFever ? 520 : 340, 0.1, 'triangle', isFever ? 880 : 210);
  puff(plan.x, plan.y, isFever ? 0xffe478 : 0xffd87c, 6);
}

function cancelCharge(keepAnimation = false) {
  charging = false;
  chargePower = 0;
  chargeFill.style.width = '8%';
  chargeLabel.textContent = '短按 · 近';
  chargeMeter.classList.remove('active');
  if (!keepAnimation && (sleighAnim.state === 'grab' || sleighAnim.state === 'holding')) playSleighLoop();
}

function beginCharge() {
  if (mode !== 'playing' || charging) return;
  charging = true;
  chargeStart = performance.now();
  chargePower = 0;
  chargeFill.style.width = '8%';
  chargeLabel.textContent = '短按 · 近';
  chargeMeter.classList.add('active');
  playSleighGrabOnce();
}

function releaseCharge() {
  if (!charging) return;
  const power = Math.min(1, (performance.now() - chargeStart) / MAX_CHARGE_MS);
  playSleighRelease();
  cancelCharge(true);
  throwGift(power);
}

function resolveGift(g) {
  let t = g.target;
  let delta = Infinity;
  if (t) {
    delta = Math.abs(g.x - (t.worldX - camera));
  }
  for (const cand of targets) {
    const d = Math.abs(g.x - (cand.worldX - camera));
    if (d < delta) {
      delta = d;
      t = cand;
    }
  }

  const targetX = t ? t.worldX - camera : g.x;
  const feedbackY = t ? t.y - 28 : g.y - 18;
  const burstY = t ? t.y : g.y;
  const hitRadius = g.magnet ? MAGNET_RADIUS : HIT_RADIUS;
  const hit = t && t.kind !== 'fake' && delta < hitRadius;

  if (hit) {
    if (isFireActive(t) && !g.magnet) {
      lives = Math.max(0, lives - 1);
      combo = 0;
      perfects = 0;
      shake = 0.28;
      popup('火焰擋住了！', targetX, feedbackY, '#ffad70');
      puff(targetX, burstY, 0xff8b45, 16);
      sound(210, 0.22, 'sawtooth', 120);
      updateHud();
      if (lives === 0) endGame();
      return;
    }

    const perfect = delta < PERFECT_RADIUS || g.magnet;
    const bonus = perfect ? 100 : 50;
    t.delivered = true;
    score += bonus * (1 + Math.min(combo, 10));

    if (perfect) {
      combo++;
      if (combo > maxCombo) maxCombo = combo;
      perfects++;
      popup(g.magnet ? '奇蹟命中！' : '完美命中！', targetX, feedbackY, '#ffe78a');
      puff(targetX, burstY, 0xffd16e, 20);
      sound(790, 0.2, 'sine', 1180);
      if (perfects >= 5) {
        fever = 5;
        perfects = 0;
        popup('聖誕奇蹟時刻！', 640, 210, '#ffe878');
        sound(980, 0.3, 'triangle', 1480);
      }
    } else {
      combo = 0;
      perfects = 0;
      popup(t.kind === 'cat' ? '貓咪接住了！' : '漂亮入洞！', targetX, feedbackY, '#c5f0df');
      puff(targetX, burstY, 0xa9e9cf, 12);
      sound(510, 0.14, 'sine', 690);
    }
    updateHud();
    return;
  }

  lives = Math.max(0, lives - 1);
  combo = 0;
  perfects = 0;
  shake = 0.3;
  const isFakeMiss = t && t.kind === 'fake' && delta < HIT_RADIUS;
  popup(isFakeMiss ? '假煙囪！' : '哎呀，沒投中！', isFakeMiss ? targetX : g.x, feedbackY, '#ffb6a8');
  puff(g.x, burstY, 0xff8d7a, 14);
  sound(190, 0.22, 'sawtooth', 115);
  updateHud();
  if (lives === 0) endGame();
}

function showOverlay(titleHtml, copyText, primaryText, secondaryText = '') {
  overlayTitle.innerHTML = titleHtml;
  overlayCopy.textContent = copyText;
  playButton.innerHTML = primaryText;
  if (secondaryText) {
    secondaryButton.textContent = secondaryText;
    secondaryButton.classList.remove('hidden');
  } else {
    secondaryButton.classList.add('hidden');
  }
  overlay.classList.remove('hidden');
}

function endGame() {
  mode = 'gameover';
  backgroundMusic.pause();
  cancelCharge();
  feverLabel.visible = false;
  showOverlay(
    '配送結束<br/><em>聖誕快樂</em>',
    `本趟得分 ${score} · 最高連擊 ${maxCombo} 次。再出發挑戰更高分！`,
    '再玩一次 <span>↻</span>',
  );
}

function pauseGame() {
  if (mode !== 'playing') return;
  mode = 'paused';
  backgroundMusic.pause();
  cancelCharge();
  showOverlay(
    '配送暫停<br/><em>休息一下？</em>',
    '隨時繼續配送，或重新出發挑戰更高分數。',
    '繼續配送 <span>→</span>',
    '重新開始',
  );
}

function resumeGame() {
  if (mode !== 'paused') return;
  mode = 'playing';
  playBackgroundMusic();
  overlay.classList.add('hidden');
  sound(520, 0.1, 'sine', 680);
}

function startGame() {
  playBackgroundMusic(true);
  clearEntities();
  camera = 0;
  score = 0;
  combo = 0;
  maxCombo = 0;
  lives = 3;
  perfects = 0;
  fever = 0;
  speed = BASE_SPEED;
  time = 0;
  lastWindChange = 0;
  throwCooldown = 0;
  shake = 0;
  wind = 1;
  windSign = 1;
  currentWindFactor = windSign * wind;
  cancelCharge();
  nextTargetId = 0;
  targets.forEach((t, i) => {
    const slot = i % chimneyXs.length;
    const tile = Math.floor(i / chimneyXs.length);
    const id = nextTargetId++;
    t.worldX = chimneyXs[slot] + tile * houseTileW;
    t.y = chimneyYs[slot];
    t.id = id;
    t.kind = pickKind(id);
    t.delivered = false;
  });
  mode = 'playing';
  overlay.classList.add('hidden');
  playSleighLoop();
  updateHud();
  windText();
  sound(590, 0.15, 'sine', 820);
}

// --- Input Handlers ---
playButton.addEventListener('click', () => {
  playButton.blur();
  if (mode === 'paused') resumeGame();
  else startGame();
});

secondaryButton.addEventListener('click', () => {
  secondaryButton.blur();
  startGame();
});

app.canvas.addEventListener('pointerdown', (e) => {
  if (mode !== 'playing') return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  e.preventDefault();
  app.canvas.setPointerCapture?.(e.pointerId);
  beginCharge();
});

window.addEventListener('pointerup', () => releaseCharge());
window.addEventListener('pointercancel', () => cancelCharge());
window.addEventListener('blur', () => cancelCharge());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    cancelCharge();
    backgroundMusic.pause();
  } else if (mode === 'playing') {
    playBackgroundMusic();
  }
});

window.addEventListener('keydown', (e) => {
  if (e.code === 'Space') {
    e.preventDefault();
    if (e.repeat) return;
    if (mode === 'title' || mode === 'gameover') startGame();
    else if (mode === 'paused') resumeGame();
    else beginCharge();
  } else if (e.code === 'Escape') {
    if (mode === 'playing') pauseGame();
    else if (mode === 'paused') resumeGame();
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'Space') releaseCharge();
});

// --- Drawing Helpers ---
function drawTarget(g, t, sx) {
  g.clear();
  if (sx < -70 || sx > W + 70) return;

  const pulse = 0.72 + 0.28 * Math.sin(time * 4 + t.id);
  const fireOn = isFireActive(t);
  const baseColor =
    t.delivered ? 0x62d6a1 : t.kind === 'fake' ? 0x9a7580 : t.kind === 'fire' ? 0xff9d53 : t.kind === 'cat' ? 0x95d6d1 : 0xffd47a;

  // Outer halo + rim + chimney opening aligned to enlarged 房子.png chimney caps
  g.ellipse(sx, t.y + 1, 42, 14).fill({ color: baseColor, alpha: 0.16 * pulse });
  g.ellipse(sx, t.y, 34, 11).stroke({ color: baseColor, width: 3, alpha: 0.86 * pulse });
  g.ellipse(sx, t.y, 20, 6.5).fill({ color: t.kind === 'fake' ? 0x26242b : 0x0f1728, alpha: 0.96 });

  if (fireOn) {
    g.moveTo(sx - 10, t.y - 2)
      .quadraticCurveTo(sx - 15, t.y - 19, sx - 2, t.y - 33)
      .quadraticCurveTo(sx + 2, t.y - 18, sx + 7, t.y - 29)
      .quadraticCurveTo(sx + 14, t.y - 12, sx + 10, t.y - 2)
      .fill({ color: 0xff7b2f, alpha: 0.95 });
    g.moveTo(sx - 5, t.y - 3)
      .quadraticCurveTo(sx, t.y - 19, sx + 5, t.y - 3)
      .fill({ color: 0xffe478, alpha: 0.92 });
  }

  if (t.kind === 'fake') {
    const puffOff = (time * 18 + t.id * 9) % 26;
    g.circle(sx + 6, t.y - 12 - puffOff, 4.5).fill({ color: 0x35343f, alpha: Math.max(0, 0.58 - puffOff / 45) });
    g.circle(sx - 5, t.y - 22 - (puffOff + 10) % 26, 5.5).fill({ color: 0x2a2933, alpha: 0.36 });
  }

  if (t.delivered) {
    g.moveTo(sx - 9, t.y - 26).lineTo(sx - 2, t.y - 19).lineTo(sx + 10, t.y - 33).stroke({
      color: 0x7ef0bc,
      width: 3.5,
      cap: 'round',
      join: 'round',
    });
  } else if (sx > 220 && sx < 960) {
    const bob = Math.sin(time * 5 + t.id) * 4;
    g.moveTo(sx, t.y - 44 + bob)
      .lineTo(sx - 8, t.y - 57 + bob)
      .lineTo(sx + 8, t.y - 57 + bob)
      .closePath()
      .fill({ color: baseColor, alpha: 0.88 * pulse });
  }
}

function drawAimArc(plan) {
  const dots = 18;
  const hitSoon = plan.target && plan.dist < HIT_RADIUS;
  const ringColor =
    hitSoon && plan.target.kind === 'fake'
      ? 0xff8577
      : hitSoon && isFireActive(plan.target)
        ? 0xffa652
        : hitSoon
          ? 0xffe28b
          : 0xcbe0ff;

  for (let i = 1; i <= dots; i++) {
    const t = (plan.flight * i) / (dots + 1);
    const x = plan.x + plan.vx * t;
    const y = plan.y + plan.vy * t + 0.5 * plan.gravity * t * t;
    aimLayer.circle(x, y, 2.2 + (i / dots) * 1.4).fill({ color: ringColor, alpha: 0.32 + (0.58 * i) / dots });
  }

  aimLayer.ellipse(plan.landingX, plan.landingY, 26, 11).stroke({ color: ringColor, width: 2.5, alpha: 0.94 });
  aimLayer.circle(plan.landingX, plan.landingY, 4.5).fill({ color: 0xfff8dc, alpha: 0.95 });
}

function updateSnow(dt) {
  const targetWind = windSign * wind;
  currentWindFactor += (targetWind - currentWindFactor) * Math.min(1, dt * 2.2);

  snowLayer.clear();
  for (const f of snowflakes) {
    const vx = currentWindFactor * f.windFactor + Math.sin(time * 1.1 + f.phase) * f.sway * 0.4;
    const vy = f.vy;
    f.x += vx * dt;
    f.y += vy * dt;

    if (f.y > H + 12) {
      f.y = -12;
      f.x = rng(0, W);
    }
    if (f.x > W + 12) f.x -= W + 24;
    else if (f.x < -12) f.x += W + 24;

    if (Math.abs(currentWindFactor) >= 2.2) {
      // Slightly angled streak so stronger wind reads immediately
      const tx = f.x - vx * 0.032;
      const ty = f.y - vy * 0.032;
      snowLayer.moveTo(tx, ty).lineTo(f.x, f.y).stroke({
        color: 0xe6f2ff,
        width: f.r * 1.05,
        alpha: f.alpha,
        cap: 'round',
      });
    } else {
      snowLayer.circle(f.x, f.y, f.r).fill({ color: 0xe8f3ff, alpha: f.alpha });
    }
  }
}

// --- Main Loop ---
app.ticker.add((tick) => {
  const dt = Math.min(tick.deltaMS / 1000, 0.05);
  const sw = app.screen.width || W;
  const sh = app.screen.height || H;
  if (sw > 0 && sh > 0) {
    root.scale.set(sw / W, sh / H);
  }

  if (mode === 'paused') return;

  time += dt;

  if (mode === 'playing') {
    speed = Math.min(BASE_SPEED + camera / SPEED_RAMP_DIST, MAX_SPEED);
    camera += speed * dt;
    throwCooldown = Math.max(0, throwCooldown - dt);

    if (time - lastWindChange > 5.5) {
      wind = Math.floor(rng(1, 5));
      windSign = Math.random() > 0.5 ? 1 : -1;
      windText();
      lastWindChange = time;
    }

    for (const t of targets) {
      if (t.worldX - camera < -260) {
        t.worldX += TILE_SPAN;
        t.id = nextTargetId++;
        t.kind = pickKind(t.id);
        t.delivered = false;
      }
    }
  }

  // Slow starry sky parallax
  const skyOffset = mode === 'title' ? (time * 6) % W : (camera * 0.08) % W;
  skyTiles[0].x = -skyOffset;
  skyTiles[1].x = W - skyOffset;

  // Houses scrolling (seamless transparent edges)
  const houseOffset = mode === 'title' ? (Math.sin(time * 0.16) * 8 + houseTileW) % houseTileW : camera % houseTileW;
  houseTiles[0].x = -houseOffset;
  houseTiles[1].x = houseTileW - houseOffset;

  // Wind-driven snowfall
  updateSnow(dt);

  // Chimney markers
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    const sx = t.worldX - camera;
    drawTarget(markerGraphics[i], t, sx);
    const cat = catSprites[i];
    cat.visible = t.kind === 'cat' && sx >= -100 && sx <= W + 100;
    if (cat.visible) {
      const texture = catTextures[t.delivered ? 1 : 0];
      if (cat.texture !== texture) {
        cat.texture = texture;
        cat.width = 78;
        cat.height = 78;
      }
      cat.x = sx + 47;
      cat.y = t.y + 8;
    }
  }

  // Aim arc while charging
  aimLayer.clear();
  if (mode === 'playing' && charging) {
    chargePower = Math.min(1, (performance.now() - chargeStart) / MAX_CHARGE_MS);
    chargeFill.style.width = `${8 + 92 * chargePower}%`;
    chargeLabel.textContent = chargePower < 0.36 ? '短按 · 近' : chargePower < 0.74 ? '中距 · 中速' : '長按 · 遠';
    drawAimArc(getShotPlan(chargePower));
  }

  // Sleigh animation + bob + fever glow
  updateSleighAnim(dt);
  sleigh.y = SLEIGH_BASE_Y + Math.sin(time * 2.5) * 4;
  sleigh.tint = fever > 0 ? 0xffdd78 : 0xffffff;

  // Update flying gifts
  if (mode === 'playing') {
    const remaining = [];
    for (const g of gifts) {
      g.age += dt;
      g.x += g.vx * dt;
      g.vy += g.gravity * dt;
      g.y += g.vy * dt;
      if (g.magnet && g.target) {
        const tx = g.target.worldX - camera;
        g.x += (tx - g.x) * Math.min(1, dt * 4.5);
      }

      if (g.age >= g.flight || g.y > 680) {
        resolveGift(g);
        giftsLayer.removeChild(g.node);
        g.node.destroy({ children: true });
      } else {
        g.node.x = g.x;
        g.node.y = g.y;
        g.halo.scale.set(1 + Math.sin(g.age * 14) * 0.08);
        g.item.rotation = Math.sin(g.age * 9) * 0.16;
        for (const sparkle of g.sparkles) {
          const twinkle = (Math.sin(g.age * 11 + sparkle.phase) + 1) * 0.5;
          sparkle.graphic.x = -g.vx * sparkle.lag;
          sparkle.graphic.y = -g.vy * sparkle.lag + 0.5 * g.gravity * sparkle.lag * sparkle.lag;
          sparkle.graphic.alpha = 0.12 + twinkle * 0.88;
          sparkle.graphic.scale.set(0.5 + twinkle * 0.7);
          sparkle.graphic.rotation = g.age * 1.4 + sparkle.phase;
        }
        remaining.push(g);
      }
    }
    gifts = remaining;
  }

  // Update burst particles in a single draw batch
  particleGraphics.clear();
  const nextParticles = [];
  for (const p of particles) {
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vy += 120 * dt;
    p.life -= dt;
    if (p.life > 0) {
      const ratio = p.life / p.max;
      particleGraphics.circle(p.x, p.y, p.size * ratio).fill({ color: p.color, alpha: Math.min(1, ratio) });
      nextParticles.push(p);
    }
  }
  particles = nextParticles;

  // Update floating text labels
  const nextFloaters = [];
  for (const f of floaters) {
    f.label.y += f.vy * dt;
    f.life -= dt;
    if (f.life > 0) {
      f.label.alpha = Math.min(1, f.life * 1.4);
      nextFloaters.push(f);
    } else {
      uiLayer.removeChild(f.label);
      f.label.destroy();
    }
  }
  floaters = nextFloaters;

  // Update fever banner
  if (fever > 0 && mode === 'playing') {
    feverLabel.visible = true;
    feverLabel.text = `✦ 聖誕奇蹟 × ${fever} ✦`;
  } else {
    feverLabel.visible = false;
  }

  // Screen shake
  if (shake > 0) {
    shake = Math.max(0, shake - dt);
    root.x = rng(-5, 5);
    root.y = rng(-3.5, 3.5);
  } else {
    root.x = 0;
    root.y = 0;
  }
});
