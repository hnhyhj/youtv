{
// 频道表。all: true 表示播放全部上传（含直播回放、短视频）；否则只播普通长视频。
const BUILT_IN = [
  { name: "NBA 篮球",   sub: "NBA 官方",          id: "UCWJ2lWNubArHWmf3FIHbfcQ", all: false },
  { name: "羽毛球",     sub: "BWF TV 世界羽联",    id: "UChh-akEbUM8_6ghGVnJd6cQ", all: false },
  { name: "网球",       sub: "Tennis TV（ATP）",   id: "UCbcxFkd6B9xUU54InHv4Tig", all: false },
  { name: "女子网球",   sub: "WTA 官方",          id: "UCaBIVVpHjq6j3tSyxwTE-8Q", all: false },
  { name: "乒乓球",     sub: "WTT 世界乒联赛事",   id: "UC9ckyA_A3MfXUa0ttxMoIZw", all: false },
  { name: "国际篮球",   sub: "FIBA 国际篮联",      id: "UCtInrnU3QbWqFGsdKT1GZtg", all: false },
  { name: "围棋",       sub: "明玥谈棋 + 海峰棋院", id: "weiqi", kind: "videos", mix: true, ids: [], all: true },
  { name: "奥运会",    sub: "Olympics 官方",      id: "UCTl3QQTvqHFjurroKxexy2Q", all: false }
  // FIFA 官方频道（UCpcTrCXblq78GZrTUTLWeBw）不允许在其他网站嵌入播放（错误 150），只能在 YouTube 上看，所以去掉了
];

// “今日赛事”台：内容来自仓库里的 daily.json（GitHub 自动任务每 6 小时更新）。
// kind: "videos" 表示这个台是一串视频 ID，而不是某个频道的上传列表。
const DAILY = { name: "今日赛事", sub: "正在读取…", id: "daily", kind: "videos", ids: [], all: true };

function load(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
  catch (e) { return fallback; }
}
function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
}

let custom = load("sportsTV.custom", []);
let channels = [];
let current = -1;        // 当前频道序号
let player = null;
let pending = null;      // 等待恢复的播放位置 {videoId, time}
let usingAll = false;    // 当前频道是否已退回到“全部上传”
let errorCount = 0;
let hasPlayed = false;   // 这次调台后是否已经放出过视频
let checkedNewest = false;  // 这次调台后是否已经检查过“有没有新视频”
let freshAvailable = false; // 后台检查发现了新视频，等当前视频播完就切过去
let lastVideoId = "";       // 正在播的视频 ID，用来判断是否换到了下一个视频
let blocked = load("sportsTV.blocked", []);  // 设为“不再播放”的视频 ID
let blockedSkips = 0;       // 连续跳过了几个“不再播放”的视频，防止全部被屏蔽时一直跳
const titles = load("sportsTV.titles", {});   // 视频标题缓存：视频 ID → 标题
const durations = load("sportsTV.dur", {});   // 视频时长缓存：视频 ID → 秒数（时长不会变，存下来下次直接用）
const guideLists = load("sportsTV.lists", {});   // 各台的视频列表：频道 ID → [视频 ID, ...]，存下来下次直接用

const FIXED_COUNT = BUILT_IN.length + 1;   // 自带的台（含今日赛事）个数，后面的是自己添加的

function buildChannels() {
  channels = [DAILY];
  for (let i = 0; i < BUILT_IN.length; i++) channels.push(BUILT_IN[i]);
  for (let i = 0; i < custom.length; i++) channels.push(custom[i]);
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
}

function renderList() {
  let html = "";
  for (let i = 0; i < channels.length; i++) {
    const c = channels[i];
    const isCustom = i >= FIXED_COUNT;
    html += '<button class="ch' + (i === current ? ' on' : '') + '" data-i="' + i + '">' +
      '<span class="num">' + (i + 1) + '</span>' +
      '<span><b>' + esc(c.name) + '</b><small>' + esc(c.sub || "") + '</small></span>' +
      (isCustom ? '<span class="del" data-del="' + i + '">删除</span>' : '') +
      '</button>';
  }
  document.getElementById("list").innerHTML = '<div style="display:grid;gap:12px">' + html + '</div>';
}

// 频道 ID 是 UC 开头；把 UC 换成 UU 是“全部上传”，换成 UULF 是“只要普通长视频”
function playlistId(c, all) {
  const rest = c.id.slice(2);
  return (all ? "UU" : "UULF") + rest;
}

// pickVideoId：从节目表里点了别的台的某个节目时，直接从那个节目开始
function tune(i, pickVideoId) {
  if (channels.length === 0) return;
  if (i < 0) i = channels.length - 1;
  if (i >= channels.length) i = 0;
  current = i;
  renderList();
  document.getElementById("msg").style.display = "none";
  const c = channels[i];
  usingAll = c.all;
  errorCount = 0;
  hasPlayed = false;
  checkedNewest = false;
  freshAvailable = false;
  lastVideoId = "";
  pending = pickVideoId ? { videoId: pickVideoId, time: 0 } : load("sportsTV.pos." + c.id, null);
  save("sportsTV.lastChannel", c.id);
  blockedSkips = 0;
  userPick = "";
  switchOnEnd = false;
  renderGuide();
  if (c.kind === "videos" && c.ids.length === 0) {
    if (player) { player.destroy(); player = null; }
    setNow(c.name + "的节目单还没读到，请稍等，或者先看别的台。");
    return;
  }
  setNow("正在调台…（如果有广告，会先播广告）");
  let startIndex = 0;
  let startSec = 0;
  if (pending) {
    const ids = c.kind === "videos" ? c.ids : (guideLists[c.id] || []);
    for (let k = 0; k < ids.length; k++) {
      if (ids[k] === pending.videoId) {
        startIndex = k;
        startSec = pending.time > 3 ? Math.floor(pending.time) : 0;
        break;
      }
    }
  }
  // 今日赛事：上次的位置如果已经看过，就从后面第一个没看过的开始，免得先看一段广告再跳过
  if (c === DAILY) {
    const k = nextUnwatched(startIndex, true);
    if (k !== startIndex) { pending = null; startSec = 0; }
    if (k >= 0) startIndex = k;
  }
  makePlayer(playerSource(c, usingAll), startIndex, startSec);
  setTimeout(refreshGuide, 3000);
}

// 一个台要播的内容：频道台是播放列表 ID（字符串），今日赛事台是一串视频 ID（数组）
function playerSource(c, all) {
  if (c.kind === "videos") return c.ids;
  return playlistId(c, all);
}

// 每次换台都拆掉旧播放器、新建一个。
// 不用 loadPlaylist：在同一个播放器里换列表时，列表内容不会真正换掉，还会继续放上一个台的视频。
// startIndex / startSec：从列表的第几个视频、第几秒开始（不传就从第一个视频开头开始）
function makePlayer(source, startIndex, startSec) {
  if (player) {
    player.destroy();
    player = null;
  }
  let el = document.getElementById("player");
  if (!el) {
    el = document.createElement("div");
    el.id = "player";
    document.getElementById("screen").prepend(el);
  }
  handledVid = "";
  advancing = false;
  lastPollTime = -1;
  lastPollVid = "";
  const vars = {
    start: startSec || 0,       // 第一个视频从第几秒开始
    autoplay: 1, rel: 0, playsinline: 1,
    loop: 1                     // 播完整个列表后从头再来
  };
  const options = { playerVars: vars, events: { onStateChange: onState, onError: onError } };
  if (typeof source === "string") {
    vars.listType = "playlist";
    vars.list = source;
    vars.index = startIndex || 0;   // 从第几个视频开始
  } else {
    // 一串视频 ID：从第 startIndex 个开始，转一圈排好。
    // 实测：YouTube 只认 playlist 参数里的视频，单独指定的 videoId 不算进列表，
    // 所以 playlist 里要放全部视频（包括第一个），videoId 也填第一个。
    const order = [];
    const s0 = startIndex || 0;
    for (let k = 0; k < source.length; k++) order.push(source[(s0 + k) % source.length]);
    options.videoId = order[0];
    vars.playlist = order.join(",");
  }
  player = new YT.Player("player", options);
}

// 实测：广告期间，播放器状态是“还没开始”(-1)，但时间读数走的是广告的时间，视频 ID 却还是正片的。
// 所以“在播正片” = 播放器状态是“正在播放”(1)，不能只看时间有没有走。
// 除了听“开始播放”通知，还每秒检查一次状态，防止通知漏掉；每个视频只处理一次。
let handledVid = "";     // 已经处理过“开始播放”的视频 ID
let advancing = false;   // 是否正在播正片（广告期间为 false）
let lastPollTime = -1;
let lastPollVid = "";

function onState(e) {
  if (e.data === YT.PlayerState.ENDED) { onEnded(); return; }
  if (e.data !== YT.PlayerState.PLAYING) return;
  const vid = player.getVideoData().video_id;
  if (vid && vid !== handledVid) onPlaying();
}

setInterval(function () {
  if (!player || !player.getCurrentTime || !player.getVideoData || current < 0) {
    advancing = false;
    return;
  }
  const t = player.getCurrentTime();
  const vid = player.getVideoData().video_id;
  const st = player.getPlayerState ? player.getPlayerState() : -1;
  advancing = vid !== "" && st === YT.PlayerState.PLAYING;
  lastPollTime = t;
  lastPollVid = vid;
  if (advancing && vid !== handledVid) onPlaying();
  // 看到九成以上就算看过
  if (advancing && vid === handledVid && !watched[vid]) {
    const d = player.getDuration ? player.getDuration() : 0;
    if (d > 0 && t >= d * 0.9) markWatched(vid);
  }
}, 1000);

function onPlaying() {
  handledVid = player.getVideoData().video_id;
  hasPlayed = true;
  errorCount = 0;
  const c = channels[current];
  const data = player.getVideoData();

  // 调台后第一次放出视频：看列表最前面是不是没见过的新视频
  if (!checkedNewest) {
    checkedNewest = true;
    // 今日赛事台的播放器列表是从续看的位置转过一圈的，“最新的”要看原始列表
    const ids = c.kind === "videos" ? c.ids : (player.getPlaylist() || []);
    if (ids.length > 0) {
      const known = load("sportsTV.newest." + c.id, null);
      const hasNew = known !== null && ids[0] !== known;
      if (hasNew && pending) {
        // 有新视频，但上次的视频还没看完：先接着看完，看完再切到最新的
        freshAvailable = true;
      } else {
        save("sportsTV.newest." + c.id, ids[0]);
      }
    }
  }

  // 已经换到下一个视频，而后台发现过新视频：重建播放器，从最新的开始播
  if (freshAvailable && !pending && lastVideoId !== "" && data.video_id !== lastVideoId) {
    freshAvailable = false;
    pending = null;
    hasPlayed = false;
    checkedNewest = false;
    lastVideoId = "";
    setNow("有新视频，正在切换到最新的…");
    makePlayer(playerSource(c, usingAll));
    return;
  }
  lastVideoId = data.video_id;

  if (pending) {
    if (data.video_id === pending.videoId) {
      // 建立播放器时一般已经从上次的位置开始了；差得多（比如列表位置没对上）才再跳一次
      if (pending.time > 3 && Math.abs(player.getCurrentTime() - pending.time) > 5) {
        player.seekTo(pending.time, true);
      }
      pending = null;
    } else {
      const ids = player.getPlaylist() || [];
      let k = -1;
      for (let i = 0; i < ids.length; i++) {
        if (ids[i] === pending.videoId) { k = i; break; }
      }
      if (k === -1) {
        pending = null;
        if (freshAvailable) {
          freshAvailable = false;
          const all = c.kind === "videos" ? c.ids : ids;
          save("sportsTV.newest." + c.id, all[0]);
        }
      } else {
        player.playVideoAt(k);
      }
    }
  }

  // 设为“不再播放”的视频：自动跳过
  if (!pending && isBlocked(data.video_id)) {
    blockedSkips = blockedSkips + 1;
    if (blockedSkips < 30) {
      setNow("跳过一个设为“不再播放”的视频…");
      player.nextVideo();
      return;
    }
  }
  blockedSkips = 0;

  // 今日赛事：自动轮到的视频如果已经看过，就跳过（自己点的照样播）
  if (!pending && c === DAILY && watched[data.video_id] && data.video_id !== userPick) {
    if (batchLeft() > 0) {
      setNow("跳过一个看过的视频…");
      player.nextVideo();
    } else {
      nextBatch();
    }
    return;
  }

  if (data.title) titles[data.video_id] = data.title;
  setNow(data.title);
  renderGuide();
}

// 换视频时 YouTube 常常先插广告，广告期间不会触发“正在播放”，
// 所以每 2 秒检查一次：列表位置或播放状态变了，就刷新标题和节目表。
let shownIdx = -1;
let shownPlaying = false;
setInterval(function () {
  if (!player || !player.getPlaylistIndex || !player.getPlayerState || current < 0) return;
  const idx = player.getPlaylistIndex();
  const playingNow = advancing;
  if (idx === shownIdx && playingNow === shownPlaying) return;
  shownIdx = idx;
  shownPlaying = playingNow;
  const data = player.getVideoData();
  // 广告期间播放器给的标题有时还是上一个视频的，所以先用节目表里按视频 ID 存的标题
  const t = data ? (titles[data.video_id] || data.title) : "";
  const paused = player.getPlayerState() === YT.PlayerState.PAUSED;
  if (t) setNow(playingNow ? t : (paused ? "已暂停：" + t : "即将播放：" + t));
  renderGuide();
}, 2000);

window.addEventListener("resize", function () { renderGuide(); });

// 每 30 秒再检查一次节目表（内容没变不会重画）
setInterval(function () { renderGuide(); }, 30000);

function isBlocked(id) {
  for (let i = 0; i < blocked.length; i++) {
    if (blocked[i] === id) return true;
  }
  return false;
}

// ================= 节目表 =================
// 一个竖着的列表：当前台的视频按播放顺序排下来，正在播的那个高亮。
// 列表可以上下滚动，往上看是播过的，往下看是接下来的，点哪个就播哪个。

const LIST_BEFORE = 10;   // 当前视频前面显示 10 个
const LIST_AFTER = 40;    // 后面显示 40 个
let guideSig = "";        // 内容没变就不重画，免得打断正在滚动的列表
let guideCurId = "";
const DEFAULT_DUR = 10 * 60;   // 读取时长时，还不知道时长的视频先按 10 分钟算      // 换了正在播的视频，才把它滚到看得见的地方

function durText(sec) {
  if (!sec) return "";
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s2 = sec % 60;
  if (h > 0) return h + ":" + twoDigits(m) + ":" + twoDigits(s2);
  return m + ":" + twoDigits(s2);
}
function twoDigits(n) { return n < 10 ? "0" + n : "" + n; }

// 某个台从哪个视频开始算（还没开播时用）
function startPointFor(c, ids) {
  const pos = load("sportsTV.pos." + c.id, null);
  if (pos) {
    for (let k = 0; k < ids.length; k++) {
      if (ids[k] === pos.videoId) return k;
    }
  }
  return 0;
}

function renderGuide() {
  const box = document.getElementById("guide");
  const titleBox = document.getElementById("guideTitle");
  if (current < 0) {
    titleBox.textContent = "节目表";
    box.innerHTML = '<p class="hint">选一个频道后，这里列出这个台的节目，点哪个就播哪个。</p>';
    guideSig = "";
    return;
  }
  const c = channels[current];
  titleBox.textContent = "节目表：" + c.name;

  let ids = null, idx = 0, fromPlayer = false;
  if (player && player.getPlaylist && player.getPlaylist()) {
    ids = player.getPlaylist();
    idx = player.getPlaylistIndex();
    if (idx < 0) idx = 0;
    fromPlayer = true;
  } else {
    ids = c.kind === "videos" ? c.ids : guideLists[c.id];
    if (ids && ids.length) idx = startPointFor(c, ids);
  }
  if (!ids || ids.length === 0) {
    box.innerHTML = '<p class="hint">正在读取节目…</p>';
    guideSig = "";
    return;
  }

  const playing = fromPlayer && player.getPlayerState && player.getPlayerState() === YT.PlayerState.PLAYING;
  let from = 0, to = ids.length;
  if (ids.length > LIST_BEFORE + LIST_AFTER + 1) {
    from = Math.max(0, idx - LIST_BEFORE);
    to = Math.min(ids.length, idx + LIST_AFTER + 1);
  }

  let html = "";
  let sig = c.id + "|" + idx + "|" + playing + "|" + from + "|" + to;
  const missing = [];
  for (let k = from; k < to; k++) {
    const id = ids[k];
    if (isBlocked(id) && k !== idx) continue;
    const title = titles[id];
    if (title === undefined) missing.push(id);
    let d = durations[id];
    if (!d && k === idx && fromPlayer && player.getDuration) d = player.getDuration();
    const isCur = k === idx;
    let label = isCur ? (fromPlayer ? (playing ? "正在播放" : "即将播放（有广告会先播广告）") : "上次看到这里") : "";
    const seen = c === DAILY && !!watched[id];
    if (!isCur && seen) label = "已看";
    if (c === DAILY && batchExtra[id]) label = (label ? label + " · " : "") + "补充";
    sig += "|" + id + ":" + (title || "") + ":" + Math.round(d || 0) + ":" + label;
    html += '<button class="item' + (isCur ? ' on' : '') + (seen && !isCur ? ' seen' : '') + '" data-k="' + k + '">' +
      '<img src="https://i.ytimg.com/vi/' + esc(id) + '/mqdefault.jpg" alt="" loading="lazy">' +
      '<span>' + (label ? '<small>' + label + '</small>' : '') +
      esc(title || "（正在读取标题…）") +
      (d ? '<em>' + durText(d) + '</em>' : '') + '</span></button>';
  }
  loadTitles(missing);
  if (sig === guideSig) return;
  guideSig = sig;

  const keep = box.scrollTop;
  box.innerHTML = html;
  const curId = c.id + ":" + ids[idx];
  if (curId !== guideCurId) {
    guideCurId = curId;
    const on = box.querySelector(".item.on");
    if (on) box.scrollTop = Math.max(0, on.offsetTop - 8);
  } else {
    box.scrollTop = keep;
  }
}

// 向 YouTube 的公开接口要标题，拿到后刷新节目表，并存下来下次直接用
function loadTitles(ids) {
  if (ids.length === 0) return;
  let left = ids.length;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    titles[id] = "";   // 先占位，避免重复请求
    fetch("https://www.youtube.com/oembed?format=json&url=" + encodeURIComponent("https://www.youtube.com/watch?v=" + id))
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { titles[id] = (j && j.title) ? j.title : "（无法读取标题）"; })
      .catch(function () { titles[id] = "（无法读取标题）"; })
      .then(function () {
        left = left - 1;
        if (left === 0) {
          save("sportsTV.titles", titles);
          renderGuide();
        }
      });
  }
}

function renderBlocked() {
  const box = document.getElementById("blockedInfo");
  if (blocked.length === 0) { box.innerHTML = ""; return; }
  box.innerHTML = '已设为不再播放：' + blocked.length + ' 个视频 <button class="linkbtn" id="unblock">全部恢复</button>';
  document.getElementById("unblock").onclick = function () {
    blocked = [];
    save("sportsTV.blocked", blocked);
    renderBlocked();
    renderGuide();
  };
}

// ---------- 后台读取各台的列表和视频时长 ----------
// 做法：建一个看不见、静音、不播放的小播放器，读取当前台的列表，
// 再把要画在节目表里的视频一个个“准备”（cue）一下，读出时长。
// 顺便检查当前台有没有新视频：有的话，等当前视频播完就切到最新的。
let guideBusy = false;

function refreshGuide() {
  if (guideBusy || !window.YT || !YT.Player || current < 0) return;
  guideBusy = true;
  probeChannel(channels[current], function () {
    guideBusy = false;
    renderGuide();
  });
}

function probeChannel(c, done) {
  let box = document.getElementById("probe");
  if (!box) {
    box = document.createElement("div");
    box.id = "probe";
    document.body.appendChild(box);
  }
  const isCurrent = current >= 0 && channels[current].id === c.id;
  const isVideos = c.kind === "videos";
  if (isVideos && c.ids.length === 0) { done(); return; }
  let waiter = null;
  let finished = false;
  let tries = 0;

  const probeOptions = {
    width: 1,
    height: 1,
    playerVars: { autoplay: 0, mute: 1 },
    events: {
      onReady: function () { waitForList(); },
      onStateChange: function (e) {
        if (e.data === YT.PlayerState.CUED && waiter) {
          const w = waiter;
          waiter = null;
          w();
        }
      }
    }
  };
  if (isVideos) {
    probeOptions.videoId = c.ids[0];
  } else {
    probeOptions.playerVars.listType = "playlist";
    probeOptions.playerVars.list = playlistId(c, isCurrent ? usingAll : c.all);
  }
  const probe = new YT.Player("probe", probeOptions);

  function finish() {
    if (finished) return;
    finished = true;
    try { probe.destroy(); } catch (e) {}
    done();
  }

  function waitForList() {
    const ids = isVideos ? c.ids : (probe.getPlaylist ? probe.getPlaylist() : null);
    if (ids && ids.length > 0) {
      guideLists[c.id] = ids;
      save("sportsTV.lists", guideLists);
      checkFresh(c, ids);
      const sp = startPointFor(c, ids);
      fillDurations(ids, sp.k, 0, 0);
    } else if (tries < 15) {
      tries = tries + 1;
      setTimeout(waitForList, 1000);
    } else {
      finish();
    }
  }

  // 从起点往后，凑够 3 小时或者看了 25 个视频就停
  function fillDurations(ids, k, count, total) {
    if (count >= 25 || total >= 3 * 3600) { finish(); return; }
    const id = ids[k % ids.length];
    if (isBlocked(id)) { fillDurations(ids, k + 1, count + 1, total); return; }
    if (durations[id]) { fillDurations(ids, k + 1, count + 1, total + durations[id]); return; }

    let called = false;
    function after() {
      if (called) return;
      called = true;
      waiter = null;
      setTimeout(function () {
        if (probe.getVideoData && probe.getVideoData().video_id === id) {
          const d = Math.round(probe.getDuration());
          if (d > 0) {
            durations[id] = d;
            save("sportsTV.dur", durations);
          }
        }
        fillDurations(ids, k + 1, count + 1, total + (durations[id] || DEFAULT_DUR));
      }, 300);
    }
    waiter = after;
    setTimeout(after, 5000);   // 5 秒还没准备好就跳过这个
    probe.cueVideoById(id);
  }
}

// 当前台的列表最前面变了，说明有新视频：等当前视频播完就切过去
function checkFresh(c, ids) {
  if (current < 0 || channels[current].id !== c.id) return;
  if (!hasPlayed || freshAvailable) return;
  const known = load("sportsTV.newest." + c.id, null);
  if (known !== null && ids[0] !== known) freshAvailable = true;
}

// YouTube 播放器的程序加载好以后，先读一遍节目表；之后每 10 分钟更新一次
window.onYouTubeIframeAPIReady = function () { refreshGuide(); };
setInterval(refreshGuide, 10 * 60 * 1000);

// 有些视频不允许在外部网页播放，或在本地区不能看：自动跳到下一个
function onError(e) {
  errorCount = errorCount + 1;
  // 这个台还一个视频都没放出来就报错，可能是“只播长视频”的列表不可用，改成全部上传再试
  if (!hasPlayed && !usingAll) {
    usingAll = true;
    makePlayer(playlistId(channels[current], true));
    return;
  }
  // 一个视频都没放出来就连续报错：整个台都不允许在其他网站播放
  if (!hasPlayed && errorCount >= 3) {
    setNow("这个台的视频不允许在其他网站播放，只能去 YouTube 上看。请换一个台。");
    return;
  }
  if (errorCount < 10) {
    setNow("这个视频不能在这里播放，跳到下一个…");
    player.nextVideo();
  } else {
    setNow("这个频道连续多个视频无法播放，请换一个台。");
  }
}

function setNow(text) {
  const name = current >= 0 ? channels[current].name : "";
  document.getElementById("now").innerHTML = '<span>' + esc(name) + '</span>' + esc(text || "");
}

// 每 5 秒记一次播放位置，下次回到这个台从这里接着看
setInterval(function () {
  if (!player || current < 0 || !player.getVideoData || !player.getPlayerState) return;
  if (!hasPlayed) return;   // 新台还没放出视频时不记录，免得把上一个台的位置记到这个台名下
  if (!advancing) return;
  const data = player.getVideoData();
  if (!data || !data.video_id) return;
  save("sportsTV.pos." + channels[current].id, { videoId: data.video_id, time: Math.floor(player.getCurrentTime()) });
}, 5000);

function togglePause() {
  if (!player || !player.getPlayerState) return;
  if (advancing) player.pauseVideo();
  else player.playVideo();
}

document.getElementById("list").addEventListener("click", function (e) {
  const del = e.target.closest("[data-del]");
  if (del) {
    const i = Number(del.dataset.del);
    custom.splice(i - FIXED_COUNT, 1);
    save("sportsTV.custom", custom);
    buildChannels();
    if (current === i) current = -1;
    renderList();
    return;
  }
  const btn = e.target.closest(".ch");
  if (btn) tune(Number(btn.dataset.i));
});

document.getElementById("chDown").onclick = function () { tune(current - 1); };
document.getElementById("chUp").onclick = function () { tune(current + 1); };
document.getElementById("prev").onclick = function () { if (player && player.previousVideo) player.previousVideo(); };
document.getElementById("next").onclick = function () { if (player && player.nextVideo) player.nextVideo(); };
document.getElementById("pause").onclick = togglePause;
document.getElementById("block").onclick = function () {
  if (!player || !player.getVideoData) return;
  const id = player.getVideoData().video_id;
  if (!id) return;
  if (!isBlocked(id)) blocked.push(id);
  save("sportsTV.blocked", blocked);
  renderBlocked();
  setNow("已设为不再播放，跳到下一个…");
  player.nextVideo();
};
document.getElementById("guide").addEventListener("click", function (e) {
  const item = e.target.closest(".item");
  if (!item || !player || !player.playVideoAt) return;
  pending = null;
  freshAvailable = false;   // 自己选的节目，不要被“切到最新”打断
  const ids = player.getPlaylist() || [];
  userPick = ids[Number(item.dataset.k)] || "";   // 自己点的，看过也照样播
  player.playVideoAt(Number(item.dataset.k));
});
document.getElementById("full").onclick = function () {
  const s = document.getElementById("screen");
  if (s.requestFullscreen) s.requestFullscreen().catch(function () {});
};

document.addEventListener("keydown", function (e) {
  if (e.target.tagName === "INPUT") return;
  if (e.key === "ArrowUp") { e.preventDefault(); tune(current - 1); }
  else if (e.key === "ArrowDown") { e.preventDefault(); tune(current + 1); }
  else if (e.key === "ArrowLeft" && player && player.previousVideo) { e.preventDefault(); player.previousVideo(); }
  else if (e.key === "ArrowRight" && player && player.nextVideo) { e.preventDefault(); player.nextVideo(); }
  else if (e.key === " ") { e.preventDefault(); togglePause(); }
});

document.getElementById("addForm").addEventListener("submit", function (e) {
  e.preventDefault();
  const name = document.getElementById("addName").value.trim();
  const id = document.getElementById("addId").value.trim();
  const msg = document.getElementById("addMsg");
  if (id.length !== 24 || id.slice(0, 2) !== "UC") {
    msg.textContent = "频道 ID 应该以 UC 开头，一共 24 个字符。";
    return;
  }
  custom.push({ name: name, sub: "自己添加", id: id, all: document.getElementById("addAll").checked });
  save("sportsTV.custom", custom);
  buildChannels();
  renderList();
  msg.textContent = "已添加：" + name;
  e.target.reset();
});

// 读取今日赛事列表
// ================= 今日赛事：记住看过的，每次 10 个，看完换一批 =================
// 一批 = daily.json 里没看过的视频（最近 14 天入选过的都在里面，最新的在前），不够 10 个就去各官方频道往前翻，补上没看过的比赛视频。
// 这一批都看完，马上换下一批；GitHub 每 6 小时生成的列表里出现新视频时，新视频排到最前面。

const BATCH_SIZE = 10;
let watched = load("sportsTV.watched", {});      // 看过的视频：视频 ID → 看完的日期
let userPick = "";                                // 在节目表里自己点的视频，看过也照样播
let dailyItems = [];                              // daily.json 里的视频（新到旧）
let batchExtra = load("sportsTV.batchExtra", {}); // 当前这批里“补充”进来的视频
let calendar = null;                              // events.json：补充时去哪些频道、认哪些词
const uploads = {};                               // 各频道的长视频列表：频道 ID → {ids, cursor}
let building = false;

function markWatched(id) {
  watched[id] = new Date().toISOString().slice(0, 10);
  // 只留最近 3000 个，免得越存越多
  const keys = Object.keys(watched);
  if (keys.length > 3000) {
    keys.sort(function (x, y) { return watched[x] < watched[y] ? -1 : 1; });
    for (let i = 0; i < keys.length - 3000; i++) delete watched[keys[i]];
  }
  save("sportsTV.watched", watched);
  renderGuide();
  if (current >= 0 && channels[current] === DAILY) {
    DAILY.sub = dailySub();
    renderList();
    // 这一批都看过了：现在就挑好下一批，等当前视频播完再换
    if (batchLeft() === 0 && DAILY.ids.indexOf(id) >= 0) nextBatch(true);
  }
}

// 从第 from 个开始（includeSelf 为 true 时包括它自己）往后找第一个没看过的，找不到返回 -1
function nextUnwatched(from, includeSelf) {
  const ids = DAILY.ids;
  for (let step = includeSelf ? 0 : 1; step <= ids.length; step++) {
    const k = (from + step) % ids.length;
    if (!watched[ids[k]] && !isBlocked(ids[k])) return k;
  }
  return -1;
}

// 一个视频播完：今日赛事要换批就换；下一个已经看过的话，直接跳到下一个没看过的
let switchOnEnd = false;
function onEnded() {
  if (current < 0 || channels[current] !== DAILY || !player) return;
  if (switchOnEnd) {
    switchOnEnd = false;
    tune(current);
    return;
  }
  // 播放器里的顺序是从开播的那个转了一圈的，按视频 ID 找回在这一批里的位置
  const vid = player.getVideoData().video_id;
  const here = DAILY.ids.indexOf(vid);
  if (here < 0) return;
  if (batchLeft() === 0) { nextBatch(); return; }
  const k = nextUnwatched(here, false);
  const order = player.getPlaylist() || [];
  const next = order[(order.indexOf(vid) + 1) % order.length];
  if (k >= 0 && DAILY.ids[k] !== next) {
    const at = order.indexOf(DAILY.ids[k]);
    if (at >= 0) player.playVideoAt(at);
  }
}

// 这一批里还有几个没看
function batchLeft() {
  let n = 0;
  for (let i = 0; i < DAILY.ids.length; i++) {
    if (!watched[DAILY.ids[i]]) n = n + 1;
  }
  return n;
}

function dailySub() {
  if (DAILY.ids.length === 0) return building ? "正在挑选节目…" : "暂时没有节目";
  let extra = 0;
  for (let i = 0; i < DAILY.ids.length; i++) {
    if (batchExtra[DAILY.ids[i]]) extra = extra + 1;
  }
  let text = "这一批 " + DAILY.ids.length + " 个，还剩 " + batchLeft() + " 个没看";
  if (extra > 0) text = text + "（补充 " + extra + " 个）";
  return text;
}

function setBatch(ids, extra) {
  DAILY.ids = ids;
  guideLists[DAILY.id] = ids;
  batchExtra = extra;
  save("sportsTV.batch", ids);
  save("sportsTV.batchExtra", extra);
  DAILY.sub = dailySub();
  renderList();
}

// 换下一批：先放今天没看过的新视频，不够再补
function nextBatch(later) {
  if (building) return;
  building = true;
  DAILY.sub = dailySub();
  renderList();
  if (!later && current >= 0 && channels[current] === DAILY) setNow("这一批看完了，正在挑选下一批…");
  const picked = [];
  const taken = {};
  for (let i = 0; i < dailyItems.length && picked.length < BATCH_SIZE; i++) {
    const id = dailyItems[i].id;
    if (watched[id] || isBlocked(id) || taken[id]) continue;
    picked.push(id);
    taken[id] = true;
  }
  const finish = function (extraIds) {
    const extra = {};
    for (let i = 0; i < extraIds.length; i++) {
      picked.push(extraIds[i]);
      extra[extraIds[i]] = true;
    }
    building = false;
    setBatch(picked, extra);
    save("sportsTV.pos." + DAILY.id, null);   // 新的一批从第一个开始
    if (current >= 0 && channels[current] === DAILY) {
      if (picked.length === 0) setNow("暂时没有没看过的比赛视频了，请先看别的台。");
      else if (later && player) switchOnEnd = true;   // 当前视频播完再换
      else tune(current);
    }
  };
  if (picked.length >= BATCH_SIZE) finish([]);
  else findExtra(BATCH_SIZE - picked.length, taken).then(finish, function () { finish([]); });
}

// ---- 补充：去各官方频道往前翻，挑没看过的比赛视频 ----

function loadCalendar() {
  if (calendar) return Promise.resolve(calendar);
  return fetch("events.json?t=" + Date.now())
    .then(function (r) { return r.json(); })
    .then(function (c) { calendar = c; return c; });
}

function hasAny(text, words) {
  text = text.toLowerCase();
  for (let i = 0; i < words.length; i++) {
    if (text.indexOf(words[i].toLowerCase()) >= 0) return true;
  }
  return false;
}

// 和 GitHub 那边挑视频的规则一样：像比赛视频、不是采访花絮、女篮只要中国队
function wantTitle(title, d, words) {
  if (!title) return false;
  if (hasAny(title, words.exclude_any)) return false;
  let include = d.include_any;
  if (d.offseason) {
    const md = new Date().toISOString().slice(5, 10);
    const off = d.offseason;
    const inside = off.from <= off.to ? (md >= off.from && md <= off.to) : (md >= off.from || md <= off.to);
    if (inside) include = include.concat(off.include_any);
  }
  if (!hasAny(title, include)) return false;
  if (d.sport === "篮球" && hasAny(title, words.women_any || []) && !hasAny(title, words.china_any || [])) return false;
  return true;
}

// 用一个看不见的播放器载入频道的长视频列表（最多 200 个，新到旧），只拿视频 ID
function waitYT() {
  return new Promise(function (resolve) {
    let tries = 0;
    const timer = setInterval(function () {
      tries = tries + 1;
      if ((window.YT && YT.Player) || tries > 60) { clearInterval(timer); resolve(); }
    }, 500);
  });
}

async function loadUploads(channelId) {
  if (uploads[channelId]) return uploads[channelId];
  await waitYT();
  return new Promise(function (resolve) {
    // 每个频道用自己的隐藏播放器，几个频道可以同时读
    const box = document.createElement("div");
    box.className = "probe-box";
    const holder = document.createElement("div");
    holder.id = "up_" + channelId;
    box.appendChild(holder);
    document.body.appendChild(box);
    let done = false;
    let p = null;
    const end = function () {
      if (done) return;
      done = true;
      let ids = [];
      try { ids = (p && p.getPlaylist && p.getPlaylist()) || []; } catch (e) {}
      try { p.destroy(); } catch (e) {}
      box.remove();
      uploads[channelId] = { ids: ids, cursor: 0 };
      resolve(uploads[channelId]);
    };
    p = new YT.Player(holder.id, {
      width: 200, height: 120,
      playerVars: { listType: "playlist", list: "UULF" + channelId.slice(2), autoplay: 0, mute: 1 },
      events: {
        onReady: function () {
          try { p.mute(); } catch (e) {}
          // 列表通常一两秒就载入了；每半秒看一次，最多等 8 秒
          let tries = 0;
          const timer = setInterval(function () {
            tries = tries + 1;
            let n = 0;
            try { n = (p.getPlaylist() || []).length; } catch (e) {}
            if (n > 0 || tries > 16) { clearInterval(timer); end(); }
          }, 500);
        },
        onError: function () { end(); }
      }
    });
    setTimeout(end, 15000);
  });
}

function fetchTitle(id) {
  if (titles[id]) return Promise.resolve(titles[id]);
  return fetch("https://www.youtube.com/oembed?format=json&url=" + encodeURIComponent("https://www.youtube.com/watch?v=" + id))
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) {
      const t = (j && j.title) ? j.title : "";
      if (t) titles[id] = t;
      return t;
    })
    .catch(function () { return ""; });
}

// 各频道轮流出一个，凑够 need 个；每个频道最多往前翻 60 个视频
async function findExtra(need, taken) {
  const cal = await loadCalendar();
  const defs = cal.defaults;
  const jobs = [];
  for (let i = 0; i < defs.length; i++) jobs.push(loadUploads(defs[i].channel));
  const pools = await Promise.all(jobs);
  const found = [];
  let progress = true;
  while (found.length < need && progress) {
    progress = false;
    for (let i = 0; i < defs.length && found.length < need; i++) {
      const up = pools[i];
      // 先一次读出接下来 12 个视频的标题（同时读，快一些）
      const ahead = [];
      for (let k = up.cursor; k < up.ids.length && k < up.cursor + 12 && k < 60; k++) ahead.push(fetchTitle(up.ids[k]));
      await Promise.all(ahead);
      while (up.cursor < up.ids.length && up.cursor < 60) {
        const id = up.ids[up.cursor];
        up.cursor = up.cursor + 1;
        progress = true;
        if (watched[id] || taken[id] || isBlocked(id)) continue;
        const title = await fetchTitle(id);
        if (wantTitle(title, defs[i], cal.words)) {
          found.push(id);
          taken[id] = true;
          break;
        }
      }
    }
  }
  save("sportsTV.titles", titles);
  return found;
}

function loadDaily() {
  fetch("daily.json?t=" + Date.now())
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      if (!d || !d.items) { DAILY.sub = "列表还没生成"; renderList(); return; }
      dailyItems = d.items;
      for (let i = 0; i < d.items.length; i++) {
        const it = d.items[i];
        if (it.title && !titles[it.id]) titles[it.id] = it.title;
      }
      // 上次的一批（刷新网页后接着用）
      if (DAILY.ids.length === 0) {
        const saved = load("sportsTV.batch", []);
        if (saved.length > 0) setBatch(saved, batchExtra);
      }
      // 今天新出、没看过、也不在这一批里的视频
      const fresh = [];
      for (let i = 0; i < d.items.length; i++) {
        const id = d.items[i].id;
        if (!watched[id] && !isBlocked(id) && DAILY.ids.indexOf(id) < 0) fresh.push(id);
      }
      if (DAILY.ids.length === 0 || batchLeft() === 0) {
        nextBatch();
        return;
      }
      if (fresh.length > 0) {
        // 新视频排到最前面，这一批里没看过的接在后面，凑满 10 个
        const ids = fresh.slice(0, BATCH_SIZE);
        const extra = {};
        for (let i = 0; i < DAILY.ids.length && ids.length < BATCH_SIZE; i++) {
          const id = DAILY.ids[i];
          if (watched[id] || ids.indexOf(id) >= 0) continue;
          ids.push(id);
          if (batchExtra[id]) extra[id] = true;
        }
        setBatch(ids, extra);
        // 正在看今日赛事：当前视频播完后，换成新的一批（从最新的开始）
        if (current >= 0 && channels[current] === DAILY && player) switchOnEnd = true;
      } else {
        DAILY.sub = dailySub();
        renderList();
      }
      afterListLoaded(DAILY);
    })
    .catch(function () { DAILY.sub = "列表读取失败"; renderList(); });
}

// 合成台（例如“围棋”= 明玥谈棋 + 海峰棋院）：内容来自 mixes.json，也由 GitHub 自动任务更新
function loadMixes() {
  fetch("mixes.json?t=" + Date.now())
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      if (!d) return;
      for (let i = 0; i < BUILT_IN.length; i++) {
        const c = BUILT_IN[i];
        if (!c.mix || !d[c.id]) continue;
        const ids = [];
        const items = d[c.id].items || [];
        for (let j = 0; j < items.length; j++) {
          ids.push(items[j].id);
          if (items[j].title && !titles[items[j].id]) titles[items[j].id] = items[j].title;
        }
        c.ids = ids;
        guideLists[c.id] = ids;
        afterListLoaded(c);
      }
    })
    .catch(function () {});
}

// 列表读到了：正在看这个台的话，刷新节目表；之前因为没内容没开播，就现在开播
function afterListLoaded(c) {
  if (current < 0 || channels[current] !== c) return;
  if (!player && c.ids.length > 0) tune(current);
  else renderGuide();
}

buildChannels();
renderList();
renderBlocked();
renderGuide();
loadDaily();
loadMixes();
setInterval(loadDaily, 30 * 60 * 1000);
setInterval(loadMixes, 30 * 60 * 1000);

// 打开网页时：如果上次看过某个台，显示“继续观看”大按钮。
// 浏览器一般不允许网页没被点击就自动带声音播放，所以需要点一下。
const lastId = load("sportsTV.lastChannel", null);
let lastIndex = -1;
for (let i = 0; i < channels.length; i++) {
  if (channels[i].id === lastId) { lastIndex = i; break; }
}
if (lastIndex >= 0) {
  const msgBox = document.getElementById("msg");
  msgBox.innerHTML = '<button class="resume" id="resume">▶ 继续观看：' + esc(channels[lastIndex].name) + '</button>';
  document.getElementById("resume").onclick = function () { tune(lastIndex); };
}
}
