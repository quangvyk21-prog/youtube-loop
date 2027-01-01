import "./style.css";

let player = null;
let apiReady = false;
let pendingVideoId = null;
let currentVideoId = "";
let currentVideoTitle = "";
let activeLoopId = null;
let monitorTimer = null;
let isSeekingProgress = false;
let playbackSpeed = 1.0;
let lastLiveSidebarSecond = -1;

let transcriptCues = [];
let currentCueIndex = -1;
let lastPracticeSegmentIndex = -1;
let lastPracticeSegmentStart = null;
let lastPracticeSegmentSeekAt = 0;
let subtitleRequestToken = 0;
const translationMemory = new Map();
const TRANSLATION_STORAGE_PREFIX = "ytloop:vi:";
const TRANSLATE_ACCESS_STORAGE_KEY = "ytloop:translateAccessCode";
const SOURCE_SUBTITLE_MASK_STORAGE_KEY = "ytloop:sourceSubtitleMask:v1";

let sourceSubtitleMaskEnabled = true;
let sourceSubtitleMaskHeightPercent = 26;
let sourceSubtitleMaskOffsetPercent = 0;

try {
  const savedMaskSettings = JSON.parse(
    localStorage.getItem(SOURCE_SUBTITLE_MASK_STORAGE_KEY) || "null"
  );

  if (savedMaskSettings && typeof savedMaskSettings === "object") {
    if (typeof savedMaskSettings.enabled === "boolean") {
      sourceSubtitleMaskEnabled = savedMaskSettings.enabled;
    }

    const savedHeight = Number(savedMaskSettings.height);
    if (Number.isFinite(savedHeight)) {
      sourceSubtitleMaskHeightPercent = Math.max(12, Math.min(48, Math.round(savedHeight)));
    }

    const savedOffset = Number(savedMaskSettings.offset);
    if (Number.isFinite(savedOffset)) {
      sourceSubtitleMaskOffsetPercent = Math.max(0, Math.min(24, Math.round(savedOffset)));
    }
  }
} catch {}

let sourceMaskResizeObserver = null;

const vocabLoadingLoops = new Set();
const vocabRefreshTimers = new Map();

let englishSubtitleBlurred = false;
let vietnameseSubtitleBlurred = false;

let suspendAutoLoop = false;
let activeComboSegmentIndex = 0;

// T = lặp riêng một câu hoàn chỉnh trong loop hiện tại.
let sentenceLoopActive = false;
let sentenceLoopSetting = false;
let sentenceLoopStart = null;
let sentenceLoopEnd = null;
let sentenceLoopCueStart = -1;
let sentenceLoopCueEnd = -1;
let activeSavedTLoopId = null;
const combineSelection = new Set();

const STORAGE_KEY = "ytloop:v5:loops";
const LAST_URL_KEY = "ytloop:v5:lastUrl";

const $ = (id) => document.getElementById(id);

const els = {
  youtubeUrl: $("youtubeUrl"),
  loadBtn: $("loadBtn"),
  urlError: $("urlError"),
  savedLoops: $("savedLoops"),
  addLoopBtn: $("addLoopBtn"),
  videoShortTitle: $("videoShortTitle"),
  currentTime: $("currentTime"),
  durationTime: $("durationTime"),
  progressBar: $("progressBar"),
  markerA: $("markerA"),
  markerB: $("markerB"),
  loopRegion: $("loopRegion"),
  playPauseBtn: $("playPauseBtn"),
  muteBtn: $("muteBtn"),
  fullscreenBtn: $("fullscreenBtn"),
  seekBackBtn: $("seekBackBtn"),
  jumpToStartBtn: $("jumpToStartBtn"),
  setStartBtn: $("setStartBtn"),
  setEndBtn: $("setEndBtn"),
  playerShell: $("playerShell"),
  loopHint: $("loopHint"),
  speedDownBtn: $("speedDownBtn"),
  speedUpBtn: $("speedUpBtn"),
  speedValue: $("speedValue"),
  subtitleBox: $("subtitleBox"),
  subtitleEnglish: $("subtitleEnglish"),
  subtitleVietnamese: $("subtitleVietnamese"),
  subtitleStatus: $("subtitleStatus"),
  videoWrap: document.querySelector(".video-wrap"),
  sourceSubtitleMask: $("sourceSubtitleMask"),
  sourceMaskToggleBtn: $("sourceMaskToggleBtn"),
  sourceMaskMoveUpBtn: $("sourceMaskMoveUpBtn"),
  sourceMaskShrinkBtn: $("sourceMaskShrinkBtn"),
  sourceMaskSizeValue: $("sourceMaskSizeValue"),
  sourceMaskGrowBtn: $("sourceMaskGrowBtn"),
  sourceMaskMoveDownBtn: $("sourceMaskMoveDownBtn"),
  combineCount: $("combineCount"),
  createCombineBtn: $("createCombineBtn"),
  clearCombineBtn: $("clearCombineBtn"),
  vocabPanel: $("vocabPanel"),
  vocabLoopName: $("vocabLoopName"),
  vocabList: $("vocabList")
};

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return "0:00";
  const total = Math.max(0, Math.floor(seconds));
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function formatLoopTime(seconds) {
  if (!Number.isFinite(seconds)) return "?";
  const total = Math.max(0, Math.floor(seconds));
  const s = total % 60;
  const totalMinutes = Math.floor(total / 60);

  if (totalMinutes >= 60) {
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  return `${String(totalMinutes).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function parseYouTubeId(value) {
  const raw = value.trim();
  if (!raw) return null;
  if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return raw;

  try {
    const url = new URL(raw);
    if (url.hostname.includes("youtu.be")) return url.pathname.split("/").filter(Boolean)[0] || null;
    if (url.hostname.includes("youtube.com")) {
      if (url.pathname === "/watch") return url.searchParams.get("v");
      if (url.pathname.startsWith("/shorts/")) return url.pathname.split("/")[2];
      if (url.pathname.startsWith("/embed/")) return url.pathname.split("/")[2];
      if (url.pathname.startsWith("/live/")) return url.pathname.split("/")[2];
    }
  } catch {}
  return null;
}

function setError(message = "") {
  els.urlError.textContent = message;
}

function escapeHtml(value = "") {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getTranslateAccessCode() {
  try {
    const saved = localStorage.getItem(TRANSLATE_ACCESS_STORAGE_KEY);
    if (saved) return saved;
  } catch {}

  const value = window.prompt("Nhập mã dịch cá nhân:");
  if (!value) return "";

  const trimmed = value.trim();

  try {
    localStorage.setItem(TRANSLATE_ACCESS_STORAGE_KEY, trimmed);
  } catch {}

  return trimmed;
}

function forgetTranslateAccessCode() {
  try {
    localStorage.removeItem(TRANSLATE_ACCESS_STORAGE_KEY);
  } catch {}
}

function loopVocabSignature(loop) {
  const segments = getLoopSegments(loop);
  if (!segments.length) return "";
  return segments
    .map(segment => `${Number(segment.start).toFixed(3)}-${Number(segment.end).toFixed(3)}`)
    .join("|");
}

function renderVocabularyPanel() {
  if (!els.vocabList || !els.vocabLoopName) return;

  const loop = getActiveLoop();

  if (!loop) {
    els.vocabLoopName.textContent = "Chưa chọn loop";
    els.vocabList.innerHTML = '<div class="vocab-empty">Tạo hoặc chọn loop để xem từ mới.</div>';
    return;
  }

  els.vocabLoopName.textContent = loop.name || "Loop";

  if (!isLoopReady(loop)) {
    els.vocabList.innerHTML = '<div class="vocab-empty">Hoàn tất start / end để tạo từ mới.</div>';
    return;
  }

  if (loop.vocabStatus === "loading" || vocabLoadingLoops.has(loop.id)) {
    els.vocabList.innerHTML = '<div class="vocab-empty">Đang tạo từ mới...</div>';
    return;
  }

  const vocab = Array.isArray(loop.vocab) ? loop.vocab : [];

  if (vocab.length) {
    els.vocabList.innerHTML = vocab
      .map(item => `
        <div class="vocab-item">
          <div class="vocab-term">${escapeHtml(item.term || "")}</div>
          <div class="vocab-meaning">${escapeHtml(item.meaningVi || "")}</div>
        </div>
      `)
      .join("");
    return;
  }

  if (loop.vocabStatus === "error") {
    els.vocabList.innerHTML = '<div class="vocab-empty">Chưa tạo được từ mới. Chọn lại loop để thử lại.</div>';
    return;
  }

  els.vocabList.innerHTML = '<div class="vocab-empty">Đang chờ transcript...</div>';
}

function getTranscriptForLoop(loop) {
  const segments = getLoopSegments(loop);
  if (!segments.length || !transcriptCues.length) return "";

  const texts = [];

  for (const segment of segments) {
    for (const cue of transcriptCues) {
      if (cue.end >= segment.start && cue.start <= segment.end) {
        if (!texts.length || texts[texts.length - 1] !== cue.text) {
          texts.push(cue.text);
        }
      }
    }
  }

  return texts.join(" ").replace(/\s+/g, " ").trim();
}

async function generateVocabularyForLoop(loopId, force = false) {
  const loop = loadAllLoops().find(item => item.id === loopId);
  if (!loop || !isLoopReady(loop)) {
    renderVocabularyPanel();
    return;
  }

  const signature = loopVocabSignature(loop);
  const existing = Array.isArray(loop.vocab) ? loop.vocab : [];

  if (!force && existing.length && loop.vocabSignature === signature) {
    renderVocabularyPanel();
    return;
  }

  if (vocabLoadingLoops.has(loopId)) return;

  const transcript = getTranscriptForLoop(loop);

  if (!transcript) {
    updateLoop(loopId, {
      vocab: [],
      vocabStatus: "waiting",
      vocabSignature: null
    });
    renderVocabularyPanel();
    return;
  }

  const accessCode = getTranslateAccessCode();

  if (!accessCode) {
    updateLoop(loopId, {
      vocab: [],
      vocabStatus: "waiting",
      vocabSignature: null
    });
    renderVocabularyPanel();
    return;
  }

  vocabLoadingLoops.add(loopId);
  updateLoop(loopId, {
    vocab: [],
    vocabStatus: "loading",
    vocabSignature: null
  });
  renderVocabularyPanel();

  try {
    const response = await fetch("/api/vocab", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-translate-access": accessCode
      },
      body: JSON.stringify({
        loopName: loop.name || "Loop",
        transcript
      })
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      if (response.status === 403) {
        forgetTranslateAccessCode();
      }
      throw new Error(data?.error || "Không tạo được từ mới.");
    }

    const latestLoop = loadAllLoops().find(item => item.id === loopId);
    if (!latestLoop || loopVocabSignature(latestLoop) !== signature) {
      return;
    }

    const items = Array.isArray(data?.items)
      ? data.items
          .map(item => ({
            term: String(item?.term || "").trim(),
            meaningVi: String(item?.meaningVi || "").trim()
          }))
          .filter(item => item.term && item.meaningVi)
          .slice(0, 8)
      : [];

    updateLoop(loopId, {
      vocab: items,
      vocabStatus: items.length ? "ready" : "empty",
      vocabSignature: signature
    });
  } catch (error) {
    updateLoop(loopId, {
      vocab: [],
      vocabStatus: "error",
      vocabSignature: null
    });

    if (activeLoopId === loopId) {
      setError(error?.message || "Không tạo được từ mới.");
    }
  } finally {
    vocabLoadingLoops.delete(loopId);
    renderVocabularyPanel();
  }
}

function scheduleVocabularyRefresh(loopId, delay = 900) {
  const oldTimer = vocabRefreshTimers.get(loopId);
  if (oldTimer) clearTimeout(oldTimer);

  const timer = setTimeout(() => {
    vocabRefreshTimers.delete(loopId);
    generateVocabularyForLoop(loopId, true);
  }, delay);

  vocabRefreshTimers.set(loopId, timer);
}

function ensureActiveLoopVocabulary() {
  const loop = getActiveLoop();
  renderVocabularyPanel();

  if (
    loop &&
    isLoopReady(loop) &&
    (!Array.isArray(loop.vocab) ||
      !loop.vocab.length ||
      loop.vocabSignature !== loopVocabSignature(loop))
  ) {
    generateVocabularyForLoop(loop.id);
  }
}

function saveLastUrl(url) {
  localStorage.setItem(LAST_URL_KEY, url);
}

function restoreLastUrl() {
  const url = localStorage.getItem(LAST_URL_KEY);
  if (url) els.youtubeUrl.value = url;
}

function getDuration() {
  try { return player?.getDuration?.() || 0; } catch { return 0; }
}

function clamp(value) {
  const duration = getDuration();
  return Math.max(0, duration > 0 ? Math.min(value, duration) : value);
}

function loadAllLoops() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
  } catch {
    return [];
  }
}

function saveAllLoops(items) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
}

function getVideoLoops() {
  const items = loadAllLoops();
  if (!currentVideoId) return items;
  return items.filter(item => item.videoId === currentVideoId);
}

function getActiveLoop() {
  return loadAllLoops().find(item => item.id === activeLoopId) || null;
}

function isCombo(loop) {
  return loop?.type === "combo" && Array.isArray(loop.segments);
}

function isSingleLoopReady(loop) {
  return !!(
    loop &&
    !isCombo(loop) &&
    Number.isFinite(loop.start) &&
    Number.isFinite(loop.end) &&
    loop.end > loop.start
  );
}

function isLoopReady(loop) {
  if (!loop) return false;

  if (isCombo(loop)) {
    return (
      loop.segments.length === 2 &&
      loop.segments.every(
        segment =>
          Number.isFinite(segment.start) &&
          Number.isFinite(segment.end) &&
          segment.end > segment.start
      )
    );
  }

  return isSingleLoopReady(loop);
}

function getLoopSegments(loop) {
  if (!loop) return [];
  if (isCombo(loop)) return loop.segments;
  if (isSingleLoopReady(loop)) return [{ start: loop.start, end: loop.end }];
  return [];
}

function createNewLoop() {
  if (!currentVideoId) {
    setError("Hãy load video trước khi tạo loop.");
    return;
  }

  const videoLoops = getVideoLoops().filter(loop => !isCombo(loop));
  const newLoop = {
    id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
    type: "single",
    videoId: currentVideoId,
    title: currentVideoTitle || "YouTube Video",
    name: `Loop ${videoLoops.length + 1}`,
    start: null,
    end: null,
    speed: playbackSpeed,
    tLoops: [],
    vocab: [],
    vocabStatus: "waiting",
    vocabSignature: null,
    createdAt: Date.now()
  };

  const items = loadAllLoops();
  items.unshift(newLoop);
  saveAllLoops(items);

  activeLoopId = newLoop.id;
  sentenceLoopActive = false;
  sentenceLoopSetting = false;
  sentenceLoopStart = null;
  sentenceLoopEnd = null;
  suspendAutoLoop = true;
  activeComboSegmentIndex = 0;
  lastLiveSidebarSecond = -1;
  renderLoops();
  updateLoopUi();
  setError("");
}

function selectLoop(id, seekToStart = false) {
  sentenceLoopActive = false;
  sentenceLoopSetting = false;
  sentenceLoopStart = null;
  sentenceLoopEnd = null;
  sentenceLoopCueStart = -1;
  sentenceLoopCueEnd = -1;
  activeSavedTLoopId = null;

  activeLoopId = id;
  suspendAutoLoop = false;
  activeComboSegmentIndex = 0;
  lastLiveSidebarSecond = -1;

  const loop = getActiveLoop();

  if (loop && Number.isFinite(loop.speed)) {
    playbackSpeed = loop.speed;
    applyPlaybackSpeed();
  }

  const segments = getLoopSegments(loop);
  if (player && seekToStart && segments.length) {
    try {
      player.seekTo(segments[0].start, true);
      player.playVideo();
    } catch {}
  }

  renderLoops();
  updateLoopUi();
  ensureActiveLoopVocabulary();
}

function deleteLoop(id) {
  const items = loadAllLoops().filter(item => item.id !== id);
  saveAllLoops(items);

  combineSelection.delete(id);

  if (activeLoopId === id) {
    activeLoopId = null;
    sentenceLoopActive = false;
    sentenceLoopSetting = false;
    sentenceLoopStart = null;
    sentenceLoopEnd = null;
    suspendAutoLoop = false;
    activeComboSegmentIndex = 0;
    lastLiveSidebarSecond = -1;
  }

  renderLoops();
  updateLoopUi();
  updateCombineToolbar();
  renderVocabularyPanel();
}

function getSavedTLoops(loop) {
  if (!loop) return [];

  const saved = Array.isArray(loop.tLoops)
    ? loop.tLoops
        .filter(
          item =>
            Number.isFinite(item?.start) &&
            Number.isFinite(item?.end) &&
            item.end > item.start
        )
        .map((item, index) => ({
          id:
            String(item.id || "") ||
            `t-${index + 1}`,
          start: Number(item.start),
          end: Number(item.end),
          createdAt:
            Number(item.createdAt) || 0
        }))
    : [];

  // Giữ lại loop T kiểu cũ nếu đã tạo ở bản trước.
  if (
    !saved.length &&
    Number.isFinite(loop.tLoopStart) &&
    Number.isFinite(loop.tLoopEnd) &&
    loop.tLoopEnd > loop.tLoopStart
  ) {
    return [
      {
        id: "legacy-t-1",
        start: loop.tLoopStart,
        end: loop.tLoopEnd,
        createdAt: 0
      }
    ];
  }

  return saved;
}

function playSavedTLoop(loopId, tLoopId) {
  const loop =
    loadAllLoops().find(
      item => item.id === loopId
    );

  if (!loop || !player) return;

  const saved = getSavedTLoops(loop);

  const tLoop =
    saved.find(
      item => item.id === tLoopId
    );

  if (!tLoop) {
    setError("Không tìm thấy loop T đã lưu.");
    return;
  }

  activeLoopId = loop.id;
  sentenceLoopSetting = false;
  sentenceLoopActive = true;
  sentenceLoopStart = tLoop.start;
  sentenceLoopEnd = tLoop.end;
  activeSavedTLoopId = tLoop.id;
  suspendAutoLoop = false;
  currentCueIndex = -1;

  player.seekTo(
    sentenceLoopStart,
    true
  );

  player.playVideo();

  updateSubtitleForTime(
    sentenceLoopStart,
    true
  );

  renderLoops();
  updateLoopUi();

  setError(
    `T • đang xem lại ${formatLoopTime(sentenceLoopStart)} - ${formatLoopTime(sentenceLoopEnd)}`
  );
}

function deleteSavedTLoop(loopId, tLoopId) {
  const loop =
    loadAllLoops().find(
      item => item.id === loopId
    );

  if (!loop) return;

  const saved =
    getSavedTLoops(loop);

  const nextSaved =
    saved.filter(
      item => item.id !== tLoopId
    );

  updateLoop(loop.id, {
    tLoops: nextSaved,
    tLoopStart: null,
    tLoopEnd: null
  });

  // Nếu đang phát đúng loop T vừa xóa thì thoát T.
  if (activeSavedTLoopId === tLoopId) {
    sentenceLoopActive = false;
    sentenceLoopSetting = false;
    sentenceLoopStart = null;
    sentenceLoopEnd = null;
    activeSavedTLoopId = null;
    suspendAutoLoop = false;
  }

  renderLoops();

  setError("Đã xóa loop T.");
}

function cancelTLoopSetting() {
  if (!sentenceLoopSetting) return;

  sentenceLoopSetting = false;
  sentenceLoopActive = false;
  sentenceLoopStart = null;
  sentenceLoopEnd = null;
  activeSavedTLoopId = null;

  // Quay về auto-loop chính bình thường.
  suspendAutoLoop =
    !isLoopReady(getActiveLoop());

  renderLoops();
  updateLoopUi();

  setError("Đã hủy tạo loop T.");
}

function updateLoop(loopId, patch) {
  const items = loadAllLoops().map(item => item.id === loopId ? { ...item, ...patch } : item);
  saveAllLoops(items);
}

function toggleCombineSelection(id) {
  const loop = loadAllLoops().find(item => item.id === id);

  if (!isSingleLoopReady(loop)) {
    setError("Chỉ ghép được loop thường đã có start và end.");
    return;
  }

  if (combineSelection.has(id)) {
    combineSelection.delete(id);
  } else {
    if (combineSelection.size >= 2) {
      setError("Chỉ chọn 2 loop. Hãy bỏ một loop trước.");
      return;
    }
    combineSelection.add(id);
  }

  setError("");
  renderLoops();
  updateCombineToolbar();
}

function clearCombineSelection() {
  combineSelection.clear();
  renderLoops();
  updateCombineToolbar();
}

function updateCombineToolbar() {
  const selected = Array.from(combineSelection);
  els.combineCount.textContent = `Ghép: ${selected.length}/2`;
  els.createCombineBtn.disabled = selected.length !== 2;
}

function createCombinedLoop() {
  const selectedIds = Array.from(combineSelection);
  if (selectedIds.length !== 2) return;

  const all = loadAllLoops();
  const selectedLoops = selectedIds
    .map(id => all.find(item => item.id === id))
    .filter(Boolean);

  if (
    selectedLoops.length !== 2 ||
    !selectedLoops.every(loop => isSingleLoopReady(loop)) ||
    !selectedLoops.every(loop => loop.videoId === currentVideoId)
  ) {
    setError("Hai loop phải thuộc cùng video và đều có start/end.");
    return;
  }

  const comboCount = getVideoLoops().filter(isCombo).length;
  const combo = {
    id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
    type: "combo",
    videoId: currentVideoId,
    title: currentVideoTitle || "YouTube Video",
    name: `Combine ${comboCount + 1}`,
    sourceLoopIds: [...selectedIds],
    segments: selectedLoops.map(loop => ({
      start: loop.start,
      end: loop.end,
      sourceName: loop.name || "Loop"
    })),
    speed: playbackSpeed,
    tLoops: [],
    vocab: [],
    vocabStatus: "waiting",
    vocabSignature: null,
    createdAt: Date.now()
  };

  all.unshift(combo);
  saveAllLoops(all);

  combineSelection.clear();
  activeLoopId = combo.id;
  sentenceLoopActive = false;
  sentenceLoopSetting = false;
  sentenceLoopStart = null;
  sentenceLoopEnd = null;
  suspendAutoLoop = false;
  activeComboSegmentIndex = 0;
  lastLiveSidebarSecond = -1;

  renderLoops();
  updateCombineToolbar();
  updateLoopUi();
  setError("");

  const firstSegment = combo.segments[0];
  if (player && firstSegment) {
    player.seekTo(firstSegment.start, true);
    player.playVideo();
  }

  renderVocabularyPanel();
  generateVocabularyForLoop(combo.id);
}

function renderLoops() {
  const loops = getVideoLoops();
  els.savedLoops.innerHTML = "";

  if (!loops.length) {
    els.savedLoops.innerHTML =
      '<div class="empty">Nhấn dấu + để tạo loop mới.</div>';
    return;
  }

  loops.forEach((loop, index) => {
    const card = document.createElement("div");
    const active = loop.id === activeLoopId;

    const selectedIndex =
      Array.from(combineSelection).indexOf(loop.id);

    const selectedForCombine =
      selectedIndex >= 0;

    card.className =
      `loop-card${active ? " active" : ""}${selectedForCombine ? " combine-selected" : ""}`;

    card.dataset.action = "select";
    card.dataset.id = loop.id;

    let timeText = "start ? - end ?";

    if (isCombo(loop)) {
      const seg = loop.segments || [];

      timeText =
        seg.length === 2
          ? `${formatLoopTime(seg[0].start)}-${formatLoopTime(seg[0].end)} + ${formatLoopTime(seg[1].start)}-${formatLoopTime(seg[1].end)}`
          : "combo lỗi";

    } else {
      const hasStart =
        Number.isFinite(loop.start);

      const hasEnd =
        Number.isFinite(loop.end);

      if (hasStart && hasEnd) {
        timeText =
          `${formatLoopTime(loop.start)} - ${formatLoopTime(loop.end)}`;

      } else if (hasStart) {
        let liveEnd = "end ?";

        if (
          active &&
          player &&
          typeof player.getCurrentTime === "function"
        ) {
          try {
            liveEnd =
              formatLoopTime(
                player.getCurrentTime()
              );
          } catch {}
        }

        timeText =
          `${formatLoopTime(loop.start)} - <span class="live-sidebar-end" data-live-loop-id="${loop.id}">${liveEnd}</span>`;

      } else if (hasEnd) {
        let liveStart = "start ?";

        if (
          active &&
          player &&
          typeof player.getCurrentTime === "function"
        ) {
          try {
            liveStart =
              formatLoopTime(
                player.getCurrentTime()
              );
          } catch {}
        }

        timeText = active
          ? `<span class="live-sidebar-start" data-live-loop-id="${loop.id}">${liveStart}</span> - ${formatLoopTime(loop.end)}`
          : `start ? - ${formatLoopTime(loop.end)}`;

      } else if (active) {
        let liveStart = "start ?";

        if (
          player &&
          typeof player.getCurrentTime === "function"
        ) {
          try {
            liveStart =
              formatLoopTime(
                player.getCurrentTime()
              );
          } catch {}
        }

        timeText =
          `<span class="live-sidebar-start" data-live-loop-id="${loop.id}">${liveStart}</span> - end ?`;
      }
    }

    const typeTag =
      isCombo(loop)
        ? "COMBINE"
        : active
          ? "ACTIVE"
          : "LOOP";

    const tLoopDraftHtml =
      active &&
      sentenceLoopSetting &&
      Number.isFinite(sentenceLoopStart)
        ? `
          <div class="t-loop-draft">
            <span>
              T START ${formatLoopTime(sentenceLoopStart)}
            </span>

            <button
              class="t-loop-draft-cancel"
              data-action="cancel-t-loop"
              title="Hủy tạo loop T"
            >
              ×
            </button>
          </div>
        `
        : "";

    const savedTLoops =
      getSavedTLoops(loop);

    const savedTLoopsHtml =
      active && savedTLoops.length
        ? `
          <div class="t-loop-saved-list">
            <div class="t-loop-saved-title">
              T ĐÃ LƯU
            </div>

            ${savedTLoops
              .map(
                (item, tIndex) => `
                  <div class="t-loop-saved-row">
                    <button
                      class="t-loop-saved-btn${activeSavedTLoopId === item.id ? " active" : ""}"
                      data-action="play-t-loop"
                      data-parent-id="${loop.id}"
                      data-t-id="${item.id}"
                      title="Nghe lại loop T${tIndex + 1}"
                    >
                      T${tIndex + 1}
                      <span>
                        ${formatLoopTime(item.start)}-${formatLoopTime(item.end)}
                      </span>
                    </button>

                    <button                      class="t-loop-delete-btn"
                      data-action="delete-t-loop"
                      data-parent-id="${loop.id}"
                      data-t-id="${item.id}"
                      title="Xóa loop T${tIndex + 1}"
                    >
                      ×
                    </button>
                  </div>
                `
              )
              .join("")}
          </div>
        `
        : "";

    const combineButton =
      !isCombo(loop) &&
      isSingleLoopReady(loop)
        ? `
          <button
            class="loop-combine${selectedForCombine ? " selected" : ""}"
            data-action="combine"
            data-id="${loop.id}"
            title="Chọn loop này để ghép"
          >
            ${selectedForCombine ? selectedIndex + 1 : "GHÉP"}
          </button>
        `
        : "";

    card.innerHTML = `
      <div class="loop-top">
        <span class="loop-name">
          ${loop.name || `Loop ${index + 1}`}
        </span>

        <span class="loop-tag">
          ${typeTag}
        </span>
      </div>

      <div class="loop-time">
        ${timeText}
      </div>

      ${tLoopDraftHtml}

      ${savedTLoopsHtml}

      ${combineButton}

      <button
        class="loop-delete"
        data-action="delete"
        data-id="${loop.id}"
        title="Xóa loop"
      >
        ×
      </button>
    `;

    els.savedLoops.appendChild(card);
  });
}
function updateLiveSidebarPreview(currentTime) {
  const loop = getActiveLoop();

  if (
    !loop ||
    isCombo(loop) ||
    (Number.isFinite(loop.start) && Number.isFinite(loop.end))
  ) {
    lastLiveSidebarSecond = -1;
    return;
  }

  const currentSecond = Math.max(0, Math.floor(currentTime));
  if (currentSecond === lastLiveSidebarSecond) return;

  lastLiveSidebarSecond = currentSecond;

  const selector = Number.isFinite(loop.start)
    ? `.live-sidebar-end[data-live-loop-id="${loop.id}"]`
    : `.live-sidebar-start[data-live-loop-id="${loop.id}"]`;

  const liveEl = document.querySelector(selector);

  if (liveEl) {
    liveEl.textContent = formatLoopTime(currentSecond);
  }
}

function updateTimelineDecor() {
  const loop = getActiveLoop();
  const duration = getDuration();

  if (isCombo(loop)) {
    const segment = loop.segments?.[activeComboSegmentIndex] || loop.segments?.[0];

    if (duration > 0 && segment) {
      els.markerA.style.left = `${(segment.start / duration) * 100}%`;
      els.markerA.classList.remove("hidden");

      els.markerB.style.left = `${(segment.end / duration) * 100}%`;
      els.markerB.classList.remove("hidden");

      const a = (segment.start / duration) * 100;
      const b = (segment.end / duration) * 100;
      els.loopRegion.style.left = `${a}%`;
      els.loopRegion.style.width = `${Math.max(0, b - a)}%`;
      els.loopRegion.classList.remove("hidden");
      return;
    }
  }

  const hasA = duration > 0 && loop && Number.isFinite(loop.start);
  const hasB = duration > 0 && loop && Number.isFinite(loop.end);

  if (hasA) {
    els.markerA.style.left = `${(loop.start / duration) * 100}%`;
    els.markerA.classList.remove("hidden");
  } else {
    els.markerA.classList.add("hidden");
  }

  if (hasB) {
    els.markerB.style.left = `${(loop.end / duration) * 100}%`;
    els.markerB.classList.remove("hidden");
  } else {
    els.markerB.classList.add("hidden");
  }

  if (hasA && hasB && loop.end > loop.start) {
    const a = (loop.start / duration) * 100;
    const b = (loop.end / duration) * 100;
    els.loopRegion.style.left = `${a}%`;
    els.loopRegion.style.width = `${Math.max(0, b - a)}%`;
    els.loopRegion.classList.remove("hidden");
  } else {
    els.loopRegion.classList.add("hidden");
  }
}

function updateSetPointButtons() {
  const loop = getActiveLoop();

  if (isCombo(loop)) {
    els.setStartBtn.classList.remove("is-set");
    els.setEndBtn.classList.remove("is-set");
    els.setStartBtn.disabled = true;
    els.setEndBtn.disabled = true;
    return;
  }

  els.setStartBtn.disabled = false;
  els.setEndBtn.disabled = false;

  const startSet = !!(loop && Number.isFinite(loop.start));
  const endSet = !!(loop && Number.isFinite(loop.end));

  els.setStartBtn.classList.toggle("is-set", startSet);
  els.setEndBtn.classList.toggle("is-set", endSet);
}

function updateLoopUi() {
  const loop = getActiveLoop();

  if (!currentVideoTitle) {
    els.videoShortTitle.textContent = "No video";
  } else {
    const short = currentVideoTitle.length > 22 ? currentVideoTitle.slice(0, 22) + "..." : currentVideoTitle;
    els.videoShortTitle.textContent = short;
  }

  if (!loop) {
    els.loopHint.textContent = "Chưa chọn loop.";
  } else if (isCombo(loop)) {
    const seg = loop.segments || [];
    const state = suspendAutoLoop ? "tạm dừng" : "đang chạy";
    els.loopHint.textContent = `Combine ${state}: ${seg.length === 2 ? "1 → 2 → 1..." : ""}`;
  } else if (isLoopReady(loop)) {
    els.loopHint.textContent =
      suspendAutoLoop
        ? `Loop tạm dừng: ${formatTime(loop.start)} - ${formatTime(loop.end)}`
        : `Loop: ${formatTime(loop.start)} - ${formatTime(loop.end)}`;
  } else {
    const a = Number.isFinite(loop.start) ? formatTime(loop.start) : "?";
    const b = Number.isFinite(loop.end) ? formatTime(loop.end) : "?";
    els.loopHint.textContent = `Đang tạo: ${a} - ${b}`;
  }

  updateSetPointButtons();
  updateTimelineDecor();
  renderVocabularyPanel();
}

function applyPlaybackSpeed() {
  playbackSpeed = Math.round(Math.min(3, Math.max(0.5, playbackSpeed)) * 100) / 100;
  els.speedValue.textContent = `${playbackSpeed.toFixed(2)}x`;

  const loop = getActiveLoop();
  if (loop) updateLoop(loop.id, { speed: playbackSpeed });

  if (player) {
    try {
      player.setPlaybackRate(playbackSpeed);
      const actual = Number(player.getPlaybackRate?.());
      if (Number.isFinite(actual) && Math.abs(actual - playbackSpeed) > 0.001) {
        els.speedValue.title = `YouTube đang phát ở ${actual}x`;
      } else {
        els.speedValue.title = "";
      }
    } catch {}
  }
}

function changeSpeed(delta) {
  playbackSpeed = Math.round((playbackSpeed + delta) * 100) / 100;
  applyPlaybackSpeed();
}

function loadVideo(videoId) {
  currentVideoId = videoId;
  activeLoopId = null;
  currentVideoTitle = "";
  suspendAutoLoop = false;
  activeComboSegmentIndex = 0;
  combineSelection.clear();

  setError("");
  resetSubtitles("Đang tải phụ đề...");

  if (!apiReady) {
    pendingVideoId = videoId;
    return;
  }

  if (!player) {
    player = new window.YT.Player("player", {
      width: "100%",
      height: "100%",
      videoId,
      playerVars: {
        playsinline: 1,
        controls: 0,
        rel: 0,
        modestbranding: 1,
        cc_load_policy: 0
      },
      events: {
        onReady: (event) => {
          startMonitor();
          observeSourceSubtitleMask();
          applyPlaybackSpeed();
          updateTitle();
          renderLoops();
          updateLoopUi();
          updateCombineToolbar();
          loadTranscript(videoId);
        },
        onStateChange: () => {
          updateTitle();
        },
        onPlaybackRateChange: (event) => {
          // YouTube chỉ hỗ trợ một số mức tốc độ thực tế.
          const actual = Number(event?.data);
          if (Number.isFinite(actual)) {
            els.speedValue.title = `Tốc độ YouTube thực tế: ${actual}x`;
          }
        }
      }
    });
  } else {
    player.loadVideoById(videoId);
    setTimeout(() => loadTranscript(videoId), 350);
  }

  saveLastUrl(els.youtubeUrl.value.trim());
  renderLoops();
  updateLoopUi();
  updateCombineToolbar();
  renderVocabularyPanel();
}

function updateTitle() {
  try {
    const data = player?.getVideoData?.();
    currentVideoTitle = data?.title || "YouTube Video";
  } catch {
    currentVideoTitle = "YouTube Video";
  }
  updateLoopUi();
}

function setStart() {
  if (!player) return;
  if (!activeLoopId) {
    setError("Nhấn dấu + để tạo loop trước.");
    return;
  }

  const loop = getActiveLoop();

  if (isCombo(loop)) {
    setError("Loop ghép không chỉnh start/end trực tiếp. Hãy chỉnh 2 loop gốc.");
    return;
  }

  // Nếu đã có start:
  // bấm nút start lần nữa để xóa start và bắt đầu chọn lại.
  if (Number.isFinite(loop?.start)) {
    updateLoop(activeLoopId, {
      start: null,
      vocab: [],
      vocabStatus: "waiting",
      vocabSignature: null
    });

    // Dừng auto-loop trong lúc đang chọn lại start.
    suspendAutoLoop = true;
    activeComboSegmentIndex = 0;
    lastLiveSidebarSecond = -1;

    renderLoops();
    updateLoopUi();
    setError("");
    return;
  }

  // Nếu chưa có start thì lấy thời gian hiện tại làm start mới.
  const t = clamp(player.getCurrentTime());
  const patch = {
    start: t,
    vocab: [],
    vocabStatus: "waiting",
    vocabSignature: null
  };

  // Nếu end cũ nằm trước start mới thì bỏ end để chọn lại.
  if (Number.isFinite(loop?.end) && loop.end <= t) {
    patch.end = null;
  }

  updateLoop(activeLoopId, patch);

  // Start đã được chốt: dừng preview start.
  lastLiveSidebarSecond = -1;

  const updatedLoop = getActiveLoop();

  // Nếu end cũ vẫn hợp lệ thì loop đủ 2 mốc và chạy lại.
  // Nếu chưa có end thì tiếp tục ở chế độ chọn end như cũ.
  suspendAutoLoop = !isLoopReady(updatedLoop);
  activeComboSegmentIndex = 0;

  renderLoops();
  updateLoopUi();
  setError("");

  if (isLoopReady(updatedLoop)) {
    scheduleVocabularyRefresh(updatedLoop.id);
  }
}

function setEnd() {
  if (!player) return;

  if (!activeLoopId) {
    setError("Nhấn dấu + để tạo loop trước.");
    return;
  }

  const loop = getActiveLoop();

  if (isCombo(loop)) {
    setError("Loop ghép không chỉnh start/end trực tiếp. Hãy chỉnh 2 loop gốc.");
    return;
  }

  if (!Number.isFinite(loop?.start)) {
    setError("Hãy chọn start trước.");
    return;
  }

  // Nếu đã có end:
  // bấm nút end lần nữa để xóa end và bắt đầu chọn lại.
  if (Number.isFinite(loop.end)) {
    updateLoop(activeLoopId, { end: null, vocab: [], vocabStatus: "waiting", vocabSignature: null });

    // Dừng auto-loop trong lúc đang chọn lại end.
    suspendAutoLoop = true;
    activeComboSegmentIndex = 0;
    lastLiveSidebarSecond = -1;

    renderLoops();
    updateLoopUi();
    setError("");
    return;
  }

  // Nếu chưa có end thì lấy thời gian hiện tại làm end mới.
  const t = clamp(player.getCurrentTime());

  if (t <= loop.start) {
    setError("End phải lớn hơn start.");
    return;
  }

  updateLoop(activeLoopId, { end: t, vocab: [], vocabStatus: "loading", vocabSignature: null });

  // Khi đủ start/end thì loop bắt đầu chạy tự động.
  suspendAutoLoop = false;
  activeComboSegmentIndex = 0;
  lastLiveSidebarSecond = -1;

  renderLoops();
  updateLoopUi();
  setError("");

  generateVocabularyForLoop(activeLoopId, true);
}

function adjustPoint(point, delta) {
  const loop = getActiveLoop();
  if (!loop || !player) return;

  // Khi đang phát T-loop:
  // 4 nút A-/A+/B-/B+ tạm thời chỉnh START/END của T-loop.
  // Khi thoát T-loop, logic phía dưới tự trở về chỉnh loop chính.
  if (
    sentenceLoopActive &&
    Number.isFinite(sentenceLoopStart) &&
    Number.isFinite(sentenceLoopEnd) &&
    activeSavedTLoopId
  ) {
    // Nút ngoài giao diện vẫn là ±0.3s,
    // nhưng khi đang chỉnh T-loop thì dùng bước ±0.15s.
    const tDelta = delta * 0.5;

    const segments = getLoopSegments(loop);

    const activeSegment =
      segments.length === 2
        ? (
            segments[activeComboSegmentIndex] ||
            segments[0]
          )
        : segments[0];

    if (!activeSegment) return;

    let nextStart = sentenceLoopStart;
    let nextEnd = sentenceLoopEnd;

    if (point === "a") {
      nextStart = Math.max(
        activeSegment.start + 0.01,
        sentenceLoopStart + tDelta
      );

      if (
        nextStart >=
        sentenceLoopEnd - 0.10
      ) {
        return;
      }
    } else {
      nextEnd = Math.min(
        activeSegment.end - 0.01,
        sentenceLoopEnd + tDelta
      );

      if (
        nextEnd <=
        sentenceLoopStart + 0.10
      ) {
        return;
      }
    }

    sentenceLoopStart = nextStart;
    sentenceLoopEnd = nextEnd;

    // Lưu lại đúng T-loop đang chỉnh.
    const saved =
      getSavedTLoops(loop);

    const nextSaved =
      saved.map(item =>
        item.id === activeSavedTLoopId
          ? {
              ...item,
              start: sentenceLoopStart,
              end: sentenceLoopEnd
            }
          : item
      );

    updateLoop(loop.id, {
      tLoops: nextSaved,
      tLoopStart: null,
      tLoopEnd: null
    });

    renderLoops();
    updateLoopUi();

    // Sau mỗi lần chỉnh, tua về START T để nghe ngay thay đổi.
    try {
      player.seekTo(
        sentenceLoopStart,
        true
      );

      player.playVideo();
    } catch {}

    currentCueIndex = -1;

    updateSubtitleForTime(
      sentenceLoopStart,
      true
    );

    setError(
      `T • ${formatLoopTime(sentenceLoopStart)} - ${formatLoopTime(sentenceLoopEnd)}`
    );

    return;
  }

  // Không ở T-loop -> giữ nguyên hành vi chỉnh loop chính.
  if (isCombo(loop)) {
    setError("Hãy chỉnh thời gian ở 2 loop gốc.");
    return;
  }

  if (point === "a") {
    if (!Number.isFinite(loop.start)) return;

    const next =
      clamp(loop.start + delta);

    if (
      Number.isFinite(loop.end) &&
      next >= loop.end
    ) {
      return;
    }

    updateLoop(loop.id, {
      start: next,
      vocab: [],
      vocabStatus: "waiting",
      vocabSignature: null
    });

  } else {
    if (!Number.isFinite(loop.end)) return;

    const next =
      clamp(loop.end + delta);

    if (
      Number.isFinite(loop.start) &&
      next <= loop.start
    ) {
      return;
    }

    updateLoop(loop.id, {
      end: next,
      vocab: [],
      vocabStatus: "waiting",
      vocabSignature: null
    });
  }

  renderLoops();
  updateLoopUi();

  const updatedLoop =
    getActiveLoop();

  if (isLoopReady(updatedLoop)) {
    suspendAutoLoop = false;
    activeComboSegmentIndex = 0;
    lastLiveSidebarSecond = -1;

    try {
      player.seekTo(
        updatedLoop.start,
        true
      );

      player.playVideo();
    } catch {}

    scheduleVocabularyRefresh(
      updatedLoop.id
    );
  }
}

function applySubtitleVisibility() {
  els.subtitleEnglish.classList.toggle("subtitle-blurred", englishSubtitleBlurred);
  els.subtitleVietnamese.classList.toggle("subtitle-blurred", vietnameseSubtitleBlurred);

  els.subtitleBox.classList.toggle("en-hidden", englishSubtitleBlurred);
  els.subtitleBox.classList.toggle("vi-hidden", vietnameseSubtitleBlurred);
}

function saveSourceSubtitleMaskSettings() {
  try {
    localStorage.setItem(
      SOURCE_SUBTITLE_MASK_STORAGE_KEY,
      JSON.stringify({
        enabled: sourceSubtitleMaskEnabled,
        height: sourceSubtitleMaskHeightPercent,
        offset: sourceSubtitleMaskOffsetPercent
      })
    );
  } catch {}
}

function updateSourceSubtitleMaskControls() {
  if (!els.sourceMaskToggleBtn) return;

  els.sourceMaskToggleBtn.textContent = sourceSubtitleMaskEnabled
    ? "CC gốc: ẨN"
    : "CC gốc: HIỆN";

  els.sourceMaskToggleBtn.classList.toggle(
    "active",
    sourceSubtitleMaskEnabled
  );

  els.sourceMaskToggleBtn.setAttribute(
    "aria-pressed",
    String(sourceSubtitleMaskEnabled)
  );

  els.sourceMaskSizeValue.textContent =
    `${sourceSubtitleMaskHeightPercent}%`;
}

function syncSourceSubtitleMask() {
  const mask = els.sourceSubtitleMask;
  if (!mask) return;

  if (!sourceSubtitleMaskEnabled) {
    mask.classList.add("hidden");
    return;
  }

  const playerNode = player?.getIframe?.() || $("player");
  const frame = playerNode?.tagName?.toLowerCase() === "iframe"
    ? playerNode
    : playerNode?.querySelector?.("iframe");

  if (!frame || !els.videoWrap) {
    mask.classList.add("hidden");
    return;
  }

  const frameRect = frame.getBoundingClientRect();
  const wrapRect = els.videoWrap.getBoundingClientRect();

  if (frameRect.width <= 0 || frameRect.height <= 0) {
    mask.classList.add("hidden");
    return;
  }

  const frameHeight = frameRect.height;
  const maskHeight = frameHeight * (sourceSubtitleMaskHeightPercent / 100);
  const maxOffset = Math.max(0, frameHeight - maskHeight - 2);
  const offset = Math.min(
    maxOffset,
    frameHeight * (sourceSubtitleMaskOffsetPercent / 100)
  );

  mask.style.left = `${frameRect.left - wrapRect.left}px`;
  mask.style.top =
    `${frameRect.top - wrapRect.top + frameHeight - maskHeight - offset}px`;
  mask.style.width = `${frameRect.width}px`;
  mask.style.height = `${maskHeight}px`;
  mask.classList.remove("hidden");
}

function observeSourceSubtitleMask() {
  if (typeof ResizeObserver === "function" && els.videoWrap) {
    sourceMaskResizeObserver?.disconnect();
    sourceMaskResizeObserver = new ResizeObserver(syncSourceSubtitleMask);
    sourceMaskResizeObserver.observe(els.videoWrap);

    const frame = player?.getIframe?.();
    if (frame) sourceMaskResizeObserver.observe(frame);
  }

  syncSourceSubtitleMask();
}

function refreshSourceSubtitleMask() {
  updateSourceSubtitleMaskControls();
  syncSourceSubtitleMask();
  saveSourceSubtitleMaskSettings();
}

function toggleSourceSubtitleMask() {
  sourceSubtitleMaskEnabled = !sourceSubtitleMaskEnabled;
  refreshSourceSubtitleMask();
}

function adjustSourceSubtitleMaskHeight(delta) {
  sourceSubtitleMaskHeightPercent = Math.max(
    12,
    Math.min(48, sourceSubtitleMaskHeightPercent + delta)
  );

  const maxOffset = Math.max(0, 50 - sourceSubtitleMaskHeightPercent);
  sourceSubtitleMaskOffsetPercent = Math.min(
    sourceSubtitleMaskOffsetPercent,
    maxOffset
  );

  refreshSourceSubtitleMask();
}

function adjustSourceSubtitleMaskPosition(delta) {
  const maxOffset = Math.max(0, 50 - sourceSubtitleMaskHeightPercent);
  sourceSubtitleMaskOffsetPercent = Math.max(
    0,
    Math.min(maxOffset, sourceSubtitleMaskOffsetPercent + delta)
  );

  refreshSourceSubtitleMask();
}

function toggleEnglishSubtitleBlur() {
  englishSubtitleBlurred = !englishSubtitleBlurred;
  applySubtitleVisibility();
}

function toggleVietnameseSubtitleBlur() {
  vietnameseSubtitleBlurred = !vietnameseSubtitleBlurred;
  applySubtitleVisibility();
}

function resetSubtitles(status = "Chưa tải phụ đề") {
  sentenceLoopActive = false;
  sentenceLoopSetting = false;
  sentenceLoopStart = null;
  sentenceLoopEnd = null;
  sentenceLoopCueStart = -1;
  sentenceLoopCueEnd = -1;
  activeSavedTLoopId = null;

  transcriptCues = [];
  currentCueIndex = -1;
  lastPracticeSegmentIndex = -1;
  lastPracticeSegmentStart = null;
  subtitleRequestToken += 1;
  els.subtitleEnglish.textContent = "";
  els.subtitleVietnamese.textContent = "";
  els.subtitleStatus.textContent = status;
  els.subtitleStatus.classList.remove("ok");
  applySubtitleVisibility();
}

function normalizeTranscriptItems(items) {
  if (!Array.isArray(items) || !items.length) return [];

  const duration = getDuration();
  const rawMax = Math.max(...items.map(item => {
    const offset = Number(item.offset) || 0;
    const dur = Number(item.duration) || 0;
    return offset + dur;
  }));

  const scale = duration > 0 && rawMax > duration * 20 ? 0.001 : 1;

  return items
    .map(item => {
      const start = (Number(item.offset) || 0) * scale;
      const dur = Math.max(0.05, (Number(item.duration) || 0) * scale);
      return {
        text: String(item.text || "").replace(/\s+/g, " ").trim(),
        start,
        end: start + dur
      };
    })
    .filter(cue => cue.text)
    .sort((a, b) => a.start - b.start);
}

async function loadTranscript(videoId) {
  const token = ++subtitleRequestToken;
  transcriptCues = [];
  currentCueIndex = -1;
  lastPracticeSegmentIndex = -1;
  lastPracticeSegmentStart = null;
  els.subtitleStatus.textContent = "Đang tải phụ đề tiếng Anh...";
  els.subtitleEnglish.textContent = "";
  els.subtitleVietnamese.textContent = "";

  try {
    const response = await fetch(`/api/transcript/${encodeURIComponent(videoId)}?lang=en`);
    const data = await response.json();

    if (token !== subtitleRequestToken) return;

    if (!response.ok) {
      throw new Error(data?.error || "Không có phụ đề.");
    }

    transcriptCues = normalizeTranscriptItems(data.items);
if (!transcriptCues.length) {
      throw new Error("Video không có phụ đề tiếng Anh.");
    }

    els.subtitleStatus.textContent = `EN + VI • ${transcriptCues.length} câu`;
    els.subtitleStatus.classList.add("ok");
    updateSubtitleForTime(player?.getCurrentTime?.() || 0, true);
    ensureActiveLoopVocabulary();
  } catch {
    if (token !== subtitleRequestToken) return;
    transcriptCues = [];
      currentCueIndex = -1;
    els.subtitleStatus.textContent = "Không lấy được phụ đề";
    els.subtitleEnglish.textContent = "Video này không có transcript tiếng Anh khả dụng.";
    els.subtitleVietnamese.textContent = "";
  }
}

function findCueIndex(time) {
  if (!transcriptCues.length) return -1;

  let low = 0;
  let high = transcriptCues.length - 1;
  let best = -1;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (transcriptCues[mid].start <= time + 0.05) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return best < 0 ? 0 : best;
}

function translationCacheKey(cue) {
  return `${currentVideoId}:${cue.start.toFixed(3)}:${cue.text}`;
}

function loadStoredTranslation(key) {
  try {
    return localStorage.getItem(TRANSLATION_STORAGE_PREFIX + key);
  } catch {
    return null;
  }
}

function saveStoredTranslation(key, value) {
  try {
    localStorage.setItem(TRANSLATION_STORAGE_PREFIX + key, value);
  } catch {}
}

async function translateCue(cue, cueIndex) {
  const key = translationCacheKey(cue);

  // Có trong RAM cache
  if (translationMemory.has(key)) {
    if (currentCueIndex === cueIndex) {
      els.subtitleVietnamese.textContent =
        translationMemory.get(key);
    }
    return;
  }

  // Có trong localStorage
  const stored = loadStoredTranslation(key);

  if (stored) {
    translationMemory.set(key, stored);

    if (currentCueIndex === cueIndex) {
      els.subtitleVietnamese.textContent = stored;
    }

    return;
  }

  const accessCode = getTranslateAccessCode();

  if (!accessCode) {
    if (currentCueIndex === cueIndex) {
      els.subtitleVietnamese.textContent =
        "Chưa bật dịch cá nhân.";
    }
    return;
  }

  // Chia transcript thành từng cụm cố định 12 câu.
  // Các câu trong cùng cụm sẽ dùng chung 1 request Gemini.
  const BATCH_SIZE = 12;
  const batchStart =
    Math.floor(cueIndex / BATCH_SIZE) * BATCH_SIZE;

  const batchEnd = Math.min(
    transcriptCues.length,
    batchStart + BATCH_SIZE
  );

  const batchKey =
    `${currentVideoId}:${batchStart}:${batchEnd}`;

  // Map promise dùng chung để tránh 12 câu gọi 12 request cùng lúc.
  if (!translateCue.batchPromises) {
    translateCue.batchPromises = new Map();
  }

  const batchPromises = translateCue.batchPromises;

  // Nếu batch chưa được gọi thì gọi đúng 1 lần.
  if (!batchPromises.has(batchKey)) {
    const promise = (async () => {
      const batchCues =
        transcriptCues.slice(batchStart, batchEnd);

      const response = await fetch("/api/translate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-translate-access": accessCode
        },
        body: JSON.stringify({
          items: batchCues.map(item => ({
            text: item.text
          }))
        })
      });

      const data = await response
        .json()
        .catch(() => ({}));

      if (!response.ok) {
        if (response.status === 403) {
          forgetTranslateAccessCode();
          throw new Error(
            "Mã dịch sai. Web sẽ hỏi lại."
          );
        }

        if (response.status === 429) {
          throw new Error(
            "Gemini đang giới hạn lượt dịch. Chờ một chút rồi thử lại."
          );
        }

        throw new Error(
          data?.error || "Không dịch được phụ đề."
        );
      }

      const translations =
        Array.isArray(data?.translations)
          ? data.translations
          : [];

      if (translations.length !== batchCues.length) {
        throw new Error(
          "Gemini trả về thiếu câu dịch."
        );
      }

      // Lưu toàn bộ 12 câu vào cache.
      batchCues.forEach((item, index) => {
        const translated = String(
          translations[index] || ""
        ).trim();

        if (!translated) return;

        const itemKey = translationCacheKey(item);

        translationMemory.set(
          itemKey,
          translated
        );

        saveStoredTranslation(
          itemKey,
          translated        );
      });
    })();

    batchPromises.set(batchKey, promise);

    promise.finally(() => {
      batchPromises.delete(batchKey);
    });
  }

  if (currentCueIndex === cueIndex) {
    els.subtitleVietnamese.textContent =
      "Đang dịch...";
  }

  try {
    await batchPromises.get(batchKey);

    const translated =
      translationMemory.get(key) ||
      loadStoredTranslation(key);

    if (currentCueIndex === cueIndex) {
      els.subtitleVietnamese.textContent =
        translated ||
        "Không dịch được câu này.";
    }
  } catch (error) {
    if (currentCueIndex === cueIndex) {
      els.subtitleVietnamese.textContent =
        error?.message ||
        "Không dịch được câu này.";
    }
  }
}
function updateSubtitleForTime(time, force = false) {
  if (!transcriptCues.length) return;

  const index = findCueIndex(time);
  if (index < 0) return;

  const cue = transcriptCues[index];
  if (!force && index === currentCueIndex) return;

  currentCueIndex = index;
  els.subtitleEnglish.textContent = cue.text || "";
  applySubtitleVisibility();
  translateCue(cue, index);
}

function cueEndsPhrase(text = "") {
  return /[,;:.!?]["')\]]*$/.test(
    String(text).trim()
  );
}

function getActivePlaybackSegment() {
  const loop = getActiveLoop();
  const segments = getLoopSegments(loop);

  if (!isLoopReady(loop) || !segments.length) {
    return null;
  }

  if (segments.length === 2) {
    return (
      segments[activeComboSegmentIndex] ||
      segments[0]
    );
  }

  return segments[0];
}

function buildPracticeSegments() {
  const playback = getActivePlaybackSegment() || {
    start: 0,
    end: getDuration() || 0
  };
  if (!transcriptCues.length || !(playback.end > playback.start)) return [];

  const TARGET_SECONDS = 2.0;
  const LONG_SENTENCE_SECONDS = 2.8;
  // Giữ toàn bộ cue gốc để thuật toán nhìn thấy ngữ cảnh trước/sau
  // ranh giới loop. Chỉ addPart() mới giới hạn mốc S vào phạm vi loop;
  // nếu cắt cue ở đây, một từ cuối như "meetings?" dễ bị cô lập thành S.
  const cues = transcriptCues
    .map((cue, cueIndex) => ({
      start: Number(cue.start) || 0,
      end: Number(cue.end) || 0,
      text: String(cue.text || "").replace(/\s+/g, " ").trim(),
      cueIndex
    }))
    .filter(cue => cue.text && cue.end > cue.start + 0.06)
    .sort((a, b) => a.start - b.start || a.cueIndex - b.cueIndex);

  const sentences = [];
  let sentence = [];
  for (const cue of cues) {
    const previous = sentence[sentence.length - 1];
    if (
      previous &&
      cue.text.toLowerCase() === previous.text.toLowerCase() &&
      cue.start < previous.end + 0.25
    ) {
      previous.end = Math.max(previous.end, cue.end);
      continue;
    }
    sentence.push(cue);
    if (/[.!?]["')\]]*$/.test(cue.text)) {
      sentences.push(sentence);
      sentence = [];
    }
  }
  if (sentence.length) sentences.push(sentence);

  const parts = [];
  const addPart = (start, end, text, cueIndex) => {
    start = Math.max(playback.start, start);
    end = Math.min(playback.end, end);
    if (end <= start + 0.08) return;
    parts.push({ start, end, text: text.trim(), cueIndex });
  };

  // Tách một caption dài thành các cụm ngắn theo dấu câu trước;
  // nếu không có dấu ngắt, chia theo cụm từ khoảng 5–7 từ.
  const splitLongCue = cue => {
    const words = cue.text.split(/\s+/).filter(Boolean);
    if (words.length <= 7) return [{ text: cue.text, words: words.length }];

    const clauses = cue.text.match(/[^,;:]+[,;:]?|[^,;:]+$/g) || [cue.text];
    const units = clauses.map(x => x.trim()).filter(Boolean);
    const grouped = [];
    let current = [];
    let count = 0;

    for (const unit of units) {
      const unitWords = unit.split(/\s+/).filter(Boolean);
      // Nếu dấu câu không tạo cụm đủ ngắn, chia cụm đó theo từ.
      const pieces = unitWords.length > 7
        ? Array.from({ length: Math.ceil(unitWords.length / 6) }, (_, i) =>
            unitWords.slice(i * 6, (i + 1) * 6).join(" "))
        : [unit];

      for (const piece of pieces) {
        const pieceWords = piece.split(/\s+/).filter(Boolean).length;
        if (count && count + pieceWords > 7) {
          grouped.push({ text: current.join(" "), words: count });
          current = [];
          count = 0;
        }
        current.push(piece);
        count += pieceWords;
        if (count >= 5 && /[,;:]$/.test(piece)) {
          grouped.push({ text: current.join(" "), words: count });
          current = [];
          count = 0;
        }
      }
    }
    if (current.length) grouped.push({ text: current.join(" "), words: count });
    return grouped.length > 1 ? grouped : [{ text: cue.text, words: words.length }];
  };

  for (const sentenceCues of sentences) {
    const sentenceStart = sentenceCues[0].start;
    const sentenceEnd = sentenceCues[sentenceCues.length - 1].end;
    const sentenceDuration = sentenceEnd - sentenceStart;
    const sentenceText = sentenceCues.map(c => c.text).join(" ").replace(/\s+/g, " ").trim();
    const sentenceWordCount = sentenceText.split(/\s+/).filter(Boolean).length;

    // Không chỉ dựa vào thời lượng caption: phụ đề có thể chứa câu rất dài
    // nhưng timestamp ngắn. Câu trên 9 từ cũng cần được xét để chia cụm.
    if (sentenceDuration <= LONG_SENTENCE_SECONDS && sentenceWordCount <= 9) {
      addPart(sentenceStart, sentenceEnd, sentenceText, sentenceCues[0].cueIndex);
      continue;
    }

    // Tách từng caption dài trước, kể cả khi câu còn nhiều caption khác.
    // Sau đó gom các mảnh nhỏ thành S khoảng 1.5–2.3 giây.
    const fragments = [];
    for (const cue of sentenceCues) {
      const chunks = splitLongCue(cue);
      const totalWords = chunks.reduce((sum, chunk) => sum + chunk.words, 0);
      let cursor = cue.start;
      let elapsedWords = 0;
      for (let i = 0; i < chunks.length; i++) {
        elapsedWords += chunks[i].words;
        const fragmentEnd = i === chunks.length - 1
          ? cue.end
          : cue.start + (cue.end - cue.start) * elapsedWords / Math.max(1, totalWords);
        fragments.push({
          start: cursor,
          end: fragmentEnd,
          text: chunks[i].text,
          cueIndex: cue.cueIndex
        });
        cursor = fragmentEnd;
      }
    }

    // Gộp fragment 1–2 từ trước khi chia thành S.
    // Fragment đầu câu được ghép với fragment kế tiếp; các fragment còn lại
    // ghép ngược vào fragment trước để không tạo S cụt ngủn.
    for (let i = 0; i < fragments.length; i++) {
      const count = fragments[i].text.split(/\s+/).filter(Boolean).length;
      if (count > 2 || fragments.length === 1) continue;

      if (i > 0) {
        const previous = fragments[i - 1];
        previous.end = fragments[i].end;
        previous.text = (previous.text + " " + fragments[i].text).trim();
        fragments.splice(i, 1);
        i--;
      } else if (i + 1 < fragments.length) {
        const next = fragments[i + 1];
        next.start = fragments[i].start;
        next.text = (fragments[i].text + " " + next.text).trim();
        fragments.splice(i, 1);
        i--;
      }
    }

    const sentencePartsStartIndex = parts.length;
    let chunk = [];
    let chunkStart = fragments[0]?.start ?? sentenceStart;
    for (let i = 0; i < fragments.length; i++) {
      const fragment = fragments[i];
      chunk.push(fragment);
      const next = fragments[i + 1];
      const elapsed = fragment.end - chunkStart;
      const wordCount = chunk.reduce((n, item) => n + item.text.split(/\s+/).filter(Boolean).length, 0);
      if (
        next &&
        wordCount >= 3 &&
        elapsed >= 1.25 &&
        (elapsed >= TARGET_SECONDS || wordCount >= 8 || next.end - chunkStart > 2.5)
      ) {
        addPart(chunkStart, fragment.end, chunk.map(item => item.text).join(" "), chunk[0].cueIndex);
        chunk = [];
        chunkStart = next.start;
      }
    }
    if (chunk.length) {
      const tailText = chunk.map(item => item.text).join(" ");
      const tailWords = tailText.split(/\s+/).filter(Boolean).length;
      const previousPart = parts.length > sentencePartsStartIndex
        ? parts[parts.length - 1]
        : null;

      // Cụm cuối chỉ có 1–2 từ thì nhập vào S ngay trước,
      // nhưng không nhập qua ranh giới sang câu kế tiếp.
      if (tailWords <= 2 && previousPart) {
        previousPart.end = sentenceEnd;
        previousPart.text = (previousPart.text + " " + tailText).trim();
      } else {
        addPart(chunkStart, sentenceEnd, tailText, chunk[0].cueIndex);
      }
    }
  }

  // Chốt ở cấp toàn bộ danh sách: không để bất kỳ S nào chỉ có 1–2 từ,
  // kể cả caption ngắn bị nhận nhầm thành một câu độc lập.
  // Ưu tiên nhập vào S trước; nếu là S đầu tiên thì nhập vào S kế tiếp.
  for (let i = 0; i < parts.length; i++) {
    const wordCount = String(parts[i].text || "").split(/\s+/).filter(Boolean).length;
    if (wordCount > 2) continue;

    if (i > 0) {
      const previous = parts[i - 1];
      previous.end = Math.max(previous.end, parts[i].end);
      previous.text = (previous.text + " " + parts[i].text).trim();
      parts.splice(i, 1);
      i--;
    } else if (i + 1 < parts.length) {
      const next = parts[i + 1];
      next.start = parts[i].start;
      next.text = (parts[i].text + " " + next.text).trim();
      parts.splice(i, 1);
      i--;
    } else {
      // Nếu loop chỉ còn đúng một S ngắn (thường do loop bắt đầu/kết thúc
      // ngay tại một cue như "meetings?"), vẫn tìm cue kề bên ngoài vùng loop
      // để ghép ngữ nghĩa; mốc phát vẫn được giữ trong phạm vi loop.
      const cueIndex = parts[i].cueIndex;
      const currentCue = transcriptCues[cueIndex];
      const previousCue = cueIndex > 0 ? transcriptCues[cueIndex - 1] : null;
      const nextCue = cueIndex + 1 < transcriptCues.length ? transcriptCues[cueIndex + 1] : null;
      const previousIsSameSentence = previousCue &&
        !/[.!?]["')\]]*$/.test(String(previousCue.text || "").trim()) &&
        currentCue.start - previousCue.end < 0.8;
      const nextIsSameSentence = nextCue &&
        !/[.!?]["')\]]*$/.test(String(currentCue?.text || "").trim()) &&
        nextCue.start - currentCue.end < 0.8;

      if (previousIsSameSentence) {
        parts[i].text = (String(previousCue.text || "").trim() + " " + parts[i].text).trim();
        parts[i].cueIndex = cueIndex - 1;
      } else if (nextIsSameSentence) {
        parts[i].text = (parts[i].text + " " + String(nextCue.text || "").trim()).trim();
      }
    }
  }

  parts.sort((a, b) => a.start - b.start);
  for (let i = 0; i < parts.length; i++) {
    // Giữ nguyên đầu câu đầu tiên; không kéo mốc về đầu vùng phát nếu đang giữa câu.
    if (i > 0 && parts[i].start < parts[i - 1].end) {
      parts[i].start = parts[i - 1].end;
    }
    if (i < parts.length - 1) {
      parts[i].end = Math.max(parts[i].start + 0.1, parts[i + 1].start);
    } else {
      parts[i].end = playback.end;
    }
  }

  // Kiểm tra lại sau khi đã chốt mốc thời gian: đoạn chỉ có 1–2 từ,
  // hoặc phát quá ngắn (vd. cue bị mép loop cắt ngang), thì nhập vào S trước.
  // Riêng S đầu tiên không có S trước nên nhập vào S kế tiếp.
  const MIN_S_SECONDS = 0.8;
  const result = parts.filter(part => part.end > part.start + 0.08);
  for (let i = 0; i < result.length && result.length > 1; i++) {
    const part = result[i];
    const wordCount = part.text.split(/\s+/).filter(Boolean).length;
    if (wordCount > 2 && part.end - part.start >= MIN_S_SECONDS) continue;

    const into = i > 0 ? i - 1 : 0;
    const first = result[into];
    const second = result[into + 1];
    result.splice(into, 2, {
      ...first,
      end: second.end,
      text: `${first.text} ${second.text}`
    });
    i = into - 1;
  }
  return result;
}

function getPracticeSegmentAt(time) {
  const parts = buildPracticeSegments();
  if (!parts.length) return null;

  const containing = parts.find(part => time >= part.start && time < part.end);
  if (containing) return containing;

  // Khi đang ở khoảng trống giữa hai cue, lấy đoạn gần nhất.
  let nearest = parts[0];
  let nearestDistance = Infinity;
  for (const part of parts) {
    const distance = time < part.start
      ? part.start - time
      : time > part.end
        ? time - part.end
        : 0;
    if (distance < nearestDistance) {
      nearest = part;
      nearestDistance = distance;
    }
  }
  return nearest;
}

function findShortLoopBounds() {
  if (!player || !transcriptCues.length) {
    return null;
  }

  const segment = getActivePlaybackSegment();
  if (!segment) return null;

  let now = 0;

  try {
    now = player.getCurrentTime();
  } catch {
    return null;
  }

  // Bắt đầu giống A/S: đúng đầu cue hiện tại.
  const cueIndex = findCueIndex(now);

  if (cueIndex < 0) return null;

  const cue = transcriptCues[cueIndex];

  if (
    !cue ||
    cue.start < segment.start ||
    cue.start >= segment.end
  ) {
    return null;
  }

  const text =
    String(cue.text || "")
      .replace(/\s+/g, " ")
      .trim();

  if (!text) return null;

  const start = Math.max(
    segment.start + 0.005,
    cue.start + 0.005
  );

  const cueEnd = Math.min(
    segment.end - 0.005,
    cue.end
  );

  const cueDuration =
    Math.max(0.2, cueEnd - cue.start);

  // Tìm dấu ngắt ĐẦU TIÊN trong chính cue hiện tại.
  // Ưu tiên đúng kiểu: đầu đoạn -> dấu phẩy/chấm gần nhất.
  const punctuationMatch =
    text.match(/[,;:.!?]/);

  let end = cueEnd;
  let phraseText = text;

  if (punctuationMatch) {
    const punctIndex =
      punctuationMatch.index ?? -1;

    if (punctIndex >= 0) {
      const textUntilPunctuation =
        text.slice(
          0,
          punctIndex + 1
        );

      phraseText =
        textUntilPunctuation.trim();

      // Canh thời gian theo SỐ TỪ trước dấu,
      // không lấy nguyên paragraph.
      const allWords =
        text
          .split(/\s+/)
          .filter(Boolean);

      const phraseWords =
        textUntilPunctuation
          .split(/\s+/)
          .filter(Boolean);

      const ratio =
        allWords.length
          ? phraseWords.length /
            allWords.length
          : (punctIndex + 1) /
            text.length;

      end =
        cue.start +
        cueDuration * ratio;

      // Caption thường trễ nhẹ; dừng sớm một chút
      // để tránh lọt từ sau dấu.
      end -= 0.12;
    }
  }

  // Nếu câu đầu quá dài, T vẫn phải ngắn,
  // nhưng KHÔNG thay đổi điểm bắt đầu.
  const MAX_T_SECONDS = 3.4;

  end = Math.min(
    end,
    start + MAX_T_SECONDS,
    segment.end - 0.005
  );

  // Không cắt vô lý quá ngắn.
  if (!(end > start + 0.35)) {
    end = Math.min(
      cueEnd,
      start + 1.2
    );
  }

  if (!(end > start + 0.15)) {
    return null;
  }

  return {
    start,
    end,
    startIndex: cueIndex,
    endIndex: cueIndex,
    phraseText
  };
}

function toggleSentenceLoop() {
  if (!player || !transcriptCues.length) {
    setError(
      "Video chưa có phụ đề để đặt loop T."
    );
    return;
  }

  const loop = getActiveLoop();

  if (!isLoopReady(loop)) {
    setError(
      "Hãy hoàn tất START / END của loop chính trước."
    );
    return;
  }

  // T3: đang loop T -> thoát loop T.
  // Loop vừa tạo vẫn nằm trong danh sách T đã lưu.
  if (sentenceLoopActive) {
    sentenceLoopActive = false;
    sentenceLoopSetting = false;
    sentenceLoopStart = null;
    sentenceLoopEnd = null;
    activeSavedTLoopId = null;
    suspendAutoLoop = false;

    renderLoops();

    setError(
      "T • đã thoát loop T. Nhấn T lần nữa để tạo loop T mới."
    );
    return;
  }

  // T2: đang chọn END -> chốt END, lưu thành một loop T mới và bắt đầu lặp.
  if (sentenceLoopSetting) {
    const end = clamp(
      player.getCurrentTime()
    );

    if (
      !Number.isFinite(sentenceLoopStart) ||
      end <= sentenceLoopStart + 0.12
    ) {
      setError(
        "END T phải nằm sau START T."
      );
      return;
    }

    const segments = getLoopSegments(loop);
    const activeSegment =
      segments.length === 2
        ? (
            segments[activeComboSegmentIndex] ||
            segments[0]
          )
        : segments[0];

    const safeEnd = Math.min(
      end,
      activeSegment.end - 0.01
    );

    if (
      safeEnd <=
      sentenceLoopStart + 0.12
    ) {
      setError(
        "END T quá gần START T."
      );
      return;
    }

    sentenceLoopEnd = safeEnd;

    const saved =
      getSavedTLoops(loop);

    const newTLoop = {
      id:
        crypto.randomUUID
          ? crypto.randomUUID()
          : `t-${Date.now()}-${Math.random()}`,
      start: sentenceLoopStart,
      end: sentenceLoopEnd,
      createdAt: Date.now()
    };

    const nextSaved = [
      ...saved,
      newTLoop
    ];

    updateLoop(loop.id, {
      tLoops: nextSaved,
      // Xóa field cũ nếu loop từng được tạo ở bản thử nghiệm trước.
      tLoopStart: null,
      tLoopEnd: null
    });

    sentenceLoopSetting = false;
    sentenceLoopActive = true;
    activeSavedTLoopId =
      newTLoop.id;

    suspendAutoLoop = false;
    currentCueIndex = -1;

    player.seekTo(
      sentenceLoopStart,
      true
    );

    player.playVideo();

    updateSubtitleForTime(
      sentenceLoopStart,
      true
    );

    renderLoops();

    setError(
      `T${nextSaved.length} • LOOP ${formatLoopTime(sentenceLoopStart)} - ${formatLoopTime(sentenceLoopEnd)}`
    );
    return;
  }

  // T bắt đầu từ đúng đoạn luyện đang chứa thời điểm video hiện tại.
  const now = player.getCurrentTime();
  const practicePart = getPracticeSegmentAt(now);

  if (!practicePart) {
    setError("Không xác định được đoạn hiện tại để bắt đầu T-loop.");
    return;
  }

  const segments = getLoopSegments(loop);
  const activeSegment =
    segments.length === 2
      ? (segments[activeComboSegmentIndex] || segments[0])
      : segments[0];

  let start = Math.max(
    activeSegment.start + 0.01,
    Math.min(practicePart.start, activeSegment.end - 0.15)
  );

  sentenceLoopStart = start;
  sentenceLoopEnd = null;
  sentenceLoopSetting = true;
  sentenceLoopActive = false;
  activeSavedTLoopId = null;

  renderLoops();

  // Cho video chạy tự do để mày tự canh END T.
  suspendAutoLoop = true;
  currentCueIndex = -1;

  player.seekTo(
    sentenceLoopStart,
    true
  );

  player.playVideo();

  updateSubtitleForTime(
    sentenceLoopStart,
    true
  );

  setError(
    `T • START ${formatLoopTime(sentenceLoopStart)} • tới chỗ muốn dừng thì nhấn T lần nữa`
  );
}

function navigateSentence(direction) {
  if (!player || !transcriptCues.length) {
    setError("Video chưa có phụ đề để tua theo câu.");
    return;
  }

  const now = player.getCurrentTime();
  const parts = buildPracticeSegments();
  if (!parts.length) {
    setError("Không tìm được đoạn luyện trong loop hiện tại.");
    return;
  }

  let currentIndex = parts.findIndex(part => now >= part.start && now < part.end);

  // Nếu YouTube chưa trả về thời gian mới sau cú seek vừa rồi,
  // chỉ giữ vùng vừa chọn khi đầu phát vẫn còn trước vùng đó.
  const lastSelectedIsValid =
    lastPracticeSegmentIndex >= 0 &&
    lastPracticeSegmentIndex < parts.length &&
    lastPracticeSegmentStart !== null &&
    Math.abs(parts[lastPracticeSegmentIndex].start - lastPracticeSegmentStart) < 0.05;

  // YouTube đôi khi trả về currentTime cũ ngay sau seek.
  // Trong khoảng ngắn sau lần tua trước, nếu thời gian báo về chưa nằm
  // trong đoạn vừa chọn thì lấy đoạn vừa chọn làm mốc cho lần A/D tiếp theo.
  const selectedPart = lastSelectedIsValid
    ? parts[lastPracticeSegmentIndex]
    : null;
  const seekIsStillPending =
    direction !== "current" &&
    selectedPart &&
    Date.now() - lastPracticeSegmentSeekAt < 1400 &&
    (now < selectedPart.start - 0.12 || now >= selectedPart.end + 0.12);

  if (seekIsStillPending) {
    currentIndex = lastPracticeSegmentIndex;
  }

  if (currentIndex < 0) {
    let nearestDistance = Infinity;
    parts.forEach((part, index) => {
      const distance = now < part.start
        ? part.start - now
        : now >= part.end
          ? now - part.end
          : 0;
      if (distance < nearestDistance) {
        nearestDistance = distance;
        currentIndex = index;
      }
    });
  }
  if (currentIndex < 0) currentIndex = 0;

  let targetIndex = currentIndex;
  if (direction === "previous") {
    targetIndex = Math.max(0, currentIndex - 1);
  } else if (direction === "next") {
    targetIndex = Math.min(parts.length - 1, currentIndex + 1);
  }

  const target = parts[targetIndex];
  lastPracticeSegmentIndex = targetIndex;
  lastPracticeSegmentStart = target.start;
  lastPracticeSegmentSeekAt = Date.now();

  // Rời T-loop đang phát hoặc đang tạo, nhưng không thay đổi các T-loop đã lưu.
  sentenceLoopActive = false;
  sentenceLoopSetting = false;
  sentenceLoopStart = null;
  sentenceLoopEnd = null;
  sentenceLoopCueStart = -1;
  sentenceLoopCueEnd = -1;
  activeSavedTLoopId = null;

  const loop = getActiveLoop();
  suspendAutoLoop = !isLoopReady(loop);
  currentCueIndex = -1;

  player.seekTo(target.start, true);
  player.playVideo();
  updateSubtitleForTime(target.start, true);
  updateLoopUi();
  setError("");
}

function startMonitor() {
  if (monitorTimer) clearInterval(monitorTimer);

  monitorTimer = setInterval(() => {
    if (!player || typeof player.getCurrentTime !== "function") return;

    let current = 0;
    try { current = player.getCurrentTime(); } catch { return; }

    els.currentTime.textContent = formatTime(current);
    updateSubtitleForTime(current);
    updateLiveSidebarPreview(current);

    const duration = getDuration();
    if (duration > 0) {
      els.durationTime.textContent = formatTime(duration);
      if (!isSeekingProgress) {
        els.progressBar.value = String(Math.round((current / duration) * 1000));
      }
    }

    const loop = getActiveLoop();

    // Trong lúc T1 -> T2, cho video chạy tự do để người dùng tự canh END.
    if (sentenceLoopSetting) {
      return;
    }

    // T Sentence Loop có ưu tiên cao nhất.
    if (
      sentenceLoopActive &&
      Number.isFinite(sentenceLoopStart) &&
      Number.isFinite(sentenceLoopEnd)
    ) {
      if (current >= sentenceLoopEnd - 0.04) {
        player.seekTo(
          sentenceLoopStart,
          true
        );
        player.playVideo();
        currentCueIndex = -1;
        updateSubtitleForTime(
          sentenceLoopStart,
          true
        );
      }

      return;
    }

    if (!suspendAutoLoop && isLoopReady(loop)) {
      const segments = getLoopSegments(loop);

      if (segments.length === 1) {
        const segment = segments[0];
        if (current >= segment.end) {
          player.seekTo(segment.start, true);
          player.playVideo();
        }
      }

      if (segments.length === 2) {
        const segment = segments[activeComboSegmentIndex] || segments[0];

        if (current >= segment.end) {
          // COMBINE chạy tuần tự vô hạn:
          // segment 1 -> segment 2 -> segment 1 -> segment 2 ...
          activeComboSegmentIndex = activeComboSegmentIndex === 0 ? 1 : 0;
          const nextSegment = segments[activeComboSegmentIndex];
          player.seekTo(nextSegment.start, true);
          player.playVideo();
          updateTimelineDecor();
        }
      }
    }
  }, 60);
}

function playPause() {
  if (!player) return;
  try {
    const state = player.getPlayerState();
    if (state === window.YT.PlayerState.PLAYING) {
      player.pauseVideo();
      els.playPauseBtn.textContent = "▶";
    } else {
      player.playVideo();
      els.playPauseBtn.textContent = "❚❚";
    }
  } catch {}
}

function toggleMute() {
  if (!player) return;
  try {
    if (player.isMuted()) {
      player.unMute();
      els.muteBtn.textContent = "🔊";
    } else {
      player.mute();
      els.muteBtn.textContent = "🔇";
    }
  } catch {}
}

function seekRelative(delta) {
  if (!player) return;
  try {
    player.seekTo(clamp(player.getCurrentTime() + delta), true);
  } catch {}
}

function jumpToStart() {
  const loop = getActiveLoop();
  if (!player || !loop) return;

  const segments = getLoopSegments(loop);
  if (!segments.length) return;

  suspendAutoLoop = false;
  activeComboSegmentIndex = 0;
  player.seekTo(segments[0].start, true);
  player.playVideo();
  updateLoopUi();
}

function toggleFullscreen() {
  const el = els.playerShell;
  if (!document.fullscreenElement) {
    el.requestFullscreen?.();
  } else {
    document.exitFullscreen?.();
  }
}

els.loadBtn.addEventListener("click", () => {
  const id = parseYouTubeId(els.youtubeUrl.value);
  if (!id) {
    setError("Link YouTube không hợp lệ.");
    return;
  }
  loadVideo(id);
});

els.youtubeUrl.addEventListener("keydown", (e) => {
  if (e.key === "Enter") els.loadBtn.click();
});

els.addLoopBtn.addEventListener("click", createNewLoop);
els.sourceMaskToggleBtn.addEventListener("click", toggleSourceSubtitleMask);
els.sourceMaskMoveUpBtn.addEventListener("click", () => adjustSourceSubtitleMaskPosition(2));
els.sourceMaskShrinkBtn.addEventListener("click", () => adjustSourceSubtitleMaskHeight(-2));
els.sourceMaskGrowBtn.addEventListener("click", () => adjustSourceSubtitleMaskHeight(2));
els.sourceMaskMoveDownBtn.addEventListener("click", () => adjustSourceSubtitleMaskPosition(-2));
els.playPauseBtn.addEventListener("click", playPause);
els.muteBtn.addEventListener("click", toggleMute);
els.fullscreenBtn.addEventListener("click", toggleFullscreen);
els.seekBackBtn.addEventListener("click", () => seekRelative(-5));
els.jumpToStartBtn.addEventListener("click", jumpToStart);
els.setStartBtn.addEventListener("click", setStart);
els.setEndBtn.addEventListener("click", setEnd);

els.speedDownBtn.addEventListener("click", () => changeSpeed(-0.05));
els.speedUpBtn.addEventListener("click", () => changeSpeed(0.05));

els.createCombineBtn.addEventListener("click", createCombinedLoop);
els.clearCombineBtn.addEventListener("click", clearCombineSelection);

document.querySelectorAll("[data-adjust]").forEach((btn) => {
  btn.addEventListener("click", () => {
    adjustPoint(btn.dataset.adjust, Number(btn.dataset.value));
  });
});

els.savedLoops.addEventListener("click", (e) => {
  const target = e.target.closest("[data-action]");
  if (!target) return;

  const { action, id } = target.dataset;

  if (action === "delete") {
    deleteLoop(id);
  } else if (action === "cancel-t-loop") {
    cancelTLoopSetting();
  } else if (action === "delete-t-loop") {
    deleteSavedTLoop(
      target.dataset.parentId,
      target.dataset.tId
    );
  } else if (action === "play-t-loop") {
    playSavedTLoop(
      target.dataset.parentId,
      target.dataset.tId
    );
  } else if (action === "combine") {
    toggleCombineSelection(id);
  } else if (action === "select") {
    selectLoop(id, true);
  }
});

els.progressBar.addEventListener("input", () => {
  isSeekingProgress = true;
});

els.progressBar.addEventListener("change", () => {
  if (!player) return;
  const duration = getDuration();
  const target = duration * (Number(els.progressBar.value) / 1000);
  player.seekTo(target, true);
  isSeekingProgress = false;
});

document.addEventListener("keydown", (e) => {
  const tag = e.target?.tagName?.toLowerCase();
  if (tag === "input" || tag === "textarea") return;

  if (e.code === "Space") {
    e.preventDefault();
    playPause();
  } else if (e.key.toLowerCase() === "a") {
    e.preventDefault();
    navigateSentence("previous");
  } else if (e.key.toLowerCase() === "s") {
    e.preventDefault();
    navigateSentence("current");
  } else if (e.key.toLowerCase() === "d") {
    e.preventDefault();
    navigateSentence("next");
  } else if (e.key.toLowerCase() === "t") {
    e.preventDefault();
    toggleSentenceLoop();
  } else if (e.key.toLowerCase() === "q") {
    e.preventDefault();
    toggleEnglishSubtitleBlur();
  } else if (e.key.toLowerCase() === "w") {    e.preventDefault();
    toggleVietnameseSubtitleBlur();
  } else if (e.key === "ArrowLeft") {
    seekRelative(-1);
  } else if (e.key === "ArrowRight") {
    seekRelative(1);
  }
});

window.onYouTubeIframeAPIReady = () => {
  apiReady = true;
  if (pendingVideoId) {
    const id = pendingVideoId;
    pendingVideoId = null;
    loadVideo(id);
  }
};

const script = document.createElement("script");
script.src = "https://www.youtube.com/iframe_api";
document.head.appendChild(script);

window.addEventListener("resize", syncSourceSubtitleMask);

restoreLastUrl();
renderLoops();
updateLoopUi();
updateCombineToolbar();
applyPlaybackSpeed();
applySubtitleVisibility();
updateSourceSubtitleMaskControls();
renderVocabularyPanel();