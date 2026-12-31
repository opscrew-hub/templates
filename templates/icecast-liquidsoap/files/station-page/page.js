// The station page's own script. Every text from a file or a stream is set as text, never as HTML,
// and the page's policy (server.mjs) refuses any script but this one.
const $ = (id) => document.getElementById(id);
/** How many files the list shows at first, and more at each press. */
const LIST_STEP = 100;
/** How often what plays is read, while the page can be seen. */
const REFRESH_MS = 10_000;

let token = "";
let maxFileBytes = Number.POSITIVE_INFINITY;
let folder = "music";
let files = { files: [], total: 0, totalBytes: 0, freeBytes: 0 };
let shown = LIST_STEP;
let djLive = false;
let uploadRequest;
let cancelled = false;

/** An answer that says what is wrong, in the server's words. */
class Problem extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
const NO_ANSWER = "The station doesn't answer. Check your connection, then try again.";

function problem(id, message) {
  $(id).textContent = message ?? "";
  $(id).hidden = !message;
}
/** Read out by a screen reader; what it says can also be seen elsewhere on the page. */
const say = (message) => {
  $("said").textContent = message;
};
const size = (bytes) =>
  bytes < 1024 ** 2
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : bytes < 1024 ** 3
      ? `${(bytes / 1024 ** 2).toFixed(1)} MB`
      : `${(bytes / 1024 ** 3).toFixed(1)} GB`;

function answered(status, text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Problem(
      "no-answer",
      status === 413
        ? "The file is larger than the server takes."
        : "The page's server isn't ready. It starts right after a deploy: try again in a minute.",
    );
  }
  if (status >= 200 && status < 300) return value;
  if (value.code === "signed-out") showSignIn(value.message);
  throw new Problem(value.code, value.message);
}

async function api(method, path, body) {
  const headers = { "x-station-token": token };
  if (body !== undefined) headers["content-type"] = "application/json";
  const answer = await fetch(`api/${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw new Problem("no-answer", NO_ANSWER);
  });
  return answered(answer.status, await answer.text());
}

function showSignIn(message) {
  token = "";
  uploadRequest?.abort();
  $("signed-in").hidden = true;
  $("sign-out").hidden = true;
  $("sign-in").hidden = false;
  problem("sign-in-problem", message);
  $("password").focus();
}

async function showStation(state) {
  ({ token, maxFileBytes } = state);
  $("sign-in").hidden = true;
  $("signed-in").hidden = false;
  $("sign-out").hidden = false;
  problem("sign-in-problem");
  await Promise.all([readPlaying(), readFiles()]);
}

/** Asks in the page's dialog; true only when the person says yes. */
function ask({ title, text, yes, no = "Cancel" }) {
  const dialog = $("ask");
  $("ask-title").textContent = title;
  $("ask-text").textContent = text;
  $("ask-yes").textContent = yes;
  $("ask-no").textContent = no;
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "yes"), { once: true });
  });
}

// What is on the air.

async function readPlaying() {
  let now;
  try {
    now = await api("GET", "now");
  } catch (error) {
    if (error.code !== "signed-out") problem("on-air-problem", error.message);
    return;
  }
  problem(
    "on-air-problem",
    now.player
      ? undefined
      : "The music player doesn't answer, so tracks can't be skipped. It may be starting. If this stays after a deploy, your project's opscrew/declared.yaml still has the player's earlier command.",
  );
  djLive = now.djLive === true;
  const title = [now.artist, now.title].filter(Boolean).join(" – ") || now.file;
  if (djLive) $("track").textContent = "A DJ is live";
  else if (now.onAir) $("track").textContent = title || "A track without a name";
  else $("track").textContent = "Nothing is playing";
  if (djLive) $("track-detail").textContent = title && title !== now.file ? title : "";
  else if (now.onAir) $("track-detail").textContent = title === now.file ? "" : (now.file ?? "");
  else {
    $("track-detail").textContent = now.empty
      ? "The stream is off while both folders are empty. Add at least one file."
      : "The stream is off. It starts within about a minute of the first upload or a restart.";
  }
  $("listeners").textContent =
    now.listeners === null
      ? "The streaming server doesn't answer."
      : now.listeners === 1
        ? "1 listener"
        : `${now.listeners} listeners`;
  $("skip").disabled = !now.player || !now.onAir || djLive;
  $("disconnect").hidden = !djLive;
}

async function press(button, path, done) {
  button.disabled = true;
  try {
    await api("POST", path);
    say(done);
    // The next track needs a moment to start.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await readPlaying();
  } catch (error) {
    problem("on-air-problem", error.message);
    button.disabled = false;
  }
}
$("skip").addEventListener("click", () => press($("skip"), "skip", "Skipped."));
$("disconnect").addEventListener("click", async () => {
  const sure = await ask({
    title: "Disconnect the DJ?",
    text: "Your music plays again at once. The DJ's program may connect again by itself: to keep a DJ out, turn the live input off in the project's settings, or change its password, and deploy.",
    yes: "Disconnect",
  });
  if (sure) await press($("disconnect"), "disconnect-dj", "The DJ is disconnected.");
  $("disconnect").disabled = false;
});

// The files.

const FOLDER_HELP = {
  music: "What the station plays, in random order.",
  fallback: "Plays when the music folder is empty or can't be read. Keep at least one file here.",
};

async function readFiles() {
  const asked = folder;
  $("folder-help").textContent = FOLDER_HELP[asked];
  try {
    const answer = await api("GET", `files?folder=${asked}`);
    if (asked !== folder) return;
    files = answer;
    problem("files-problem");
  } catch (error) {
    if (error.code !== "signed-out") problem("files-problem", error.message);
    return;
  }
  drawFiles();
}

function drawFiles() {
  const { total, totalBytes, freeBytes } = files;
  $("summary").textContent = `${
    total === 0
      ? "No files in this folder yet."
      : `${total === 1 ? "1 file" : `${total} files`}, ${size(totalBytes)}.`
  } Room for ${size(freeBytes)} more on the server.`;
  $("files").replaceChildren(
    ...files.files.slice(0, shown).map((file) => {
      const item = document.createElement("li");
      const name = document.createElement("span");
      const detail = document.createElement("small");
      const button = document.createElement("button");
      detail.textContent = size(file.size);
      name.append(file.path, detail);
      button.type = "button";
      button.textContent = "Delete";
      button.setAttribute("aria-label", `Delete ${file.path}`);
      button.addEventListener("click", () => remove(file));
      item.append(name, button);
      return item;
    }),
  );
  $("more").hidden = shown >= files.files.length;
}
$("more").addEventListener("click", () => {
  const next = shown;
  shown += LIST_STEP;
  drawFiles();
  $("files").children[next]?.querySelector("button").focus();
});

async function remove(file) {
  const from = folder;
  const sure = await ask({
    title: "Delete this file?",
    text: `${file.path} is deleted from the server. This can't be undone here.`,
    yes: "Delete",
  });
  if (!sure) return;
  try {
    await api("POST", "delete", { folder: from, path: file.path });
    say(`Deleted ${file.path}.`);
  } catch (error) {
    if (error.code !== "gone") return problem("files-problem", error.message);
  }
  await readFiles();
  // The pressed button is gone: the list's heading is the nearest place that stays.
  $("files-title").tabIndex = -1;
  $("files-title").focus();
}

for (const input of document.getElementsByName("folder")) {
  input.addEventListener("change", () => {
    folder = input.value;
    shown = LIST_STEP;
    readFiles();
  });
}

// Uploads, one after the other.

function result(message, isProblem) {
  const item = document.createElement("li");
  item.textContent = message;
  if (isProblem) item.className = "problem";
  $("results").append(item);
  say(message);
}

/** Sends one file. Only XMLHttpRequest says how much of a request has been sent. */
function send(file, into, replace) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    uploadRequest = request;
    const query = new URLSearchParams({ folder: into, name: file.name.normalize() });
    if (replace) query.set("replace", "1");
    request.open("POST", `api/files?${query}`);
    request.setRequestHeader("x-station-token", token);
    request.setRequestHeader("content-type", "application/octet-stream");
    request.upload.addEventListener("progress", (event) => {
      $("progress").value = (event.loaded / event.total) * 100;
    });
    request.addEventListener("load", () => {
      try {
        resolve(answered(request.status, request.responseText));
      } catch (error) {
        reject(error);
      }
    });
    request.addEventListener("error", () => reject(new Problem("no-answer", NO_ANSWER)));
    request.addEventListener("abort", () => reject(new Problem("cancelled", "Cancelled.")));
    request.send(file);
  });
}

async function uploadOne(file, into) {
  if (file.size > maxFileBytes) {
    throw new Problem(
      "too-large",
      `The file is over ${size(maxFileBytes)}, the most this page takes.`,
    );
  }
  const start = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  let replace = false;
  try {
    await api("POST", "check", {
      folder: into,
      name: file.name.normalize(),
      size: file.size,
      start: btoa(String.fromCharCode(...start)),
    });
  } catch (error) {
    if (error.code !== "exists") throw error;
    replace = await ask({
      title: "Replace this file?",
      text: `${file.name} is already in the ${into} folder.`,
      yes: "Replace",
      no: "Keep the old one",
    });
    if (!replace) throw new Problem("kept", "Kept the file that was there.");
  }
  if (cancelled) throw new Problem("cancelled", "Cancelled.");
  await send(file, into, replace);
}

$("choose").addEventListener("change", async () => {
  const chosen = [...$("choose").files];
  const into = folder;
  if (chosen.length === 0) return;
  cancelled = false;
  $("choose").disabled = true;
  $("results").replaceChildren();
  $("upload").hidden = false;
  for (const [index, file] of chosen.entries()) {
    const count = chosen.length > 1 ? ` (${index + 1} of ${chosen.length})` : "";
    $("upload-name").textContent = `Uploading ${file.name}${count}`;
    $("progress").value = 0;
    try {
      await uploadOne(file, into);
      result(`${file.name} is on the server.`);
    } catch (error) {
      if (token === "") break;
      result(`${file.name}: ${error.message}`, error.code !== "kept" && error.code !== "cancelled");
    }
    if (cancelled) break;
  }
  uploadRequest = undefined;
  $("upload").hidden = true;
  $("choose").value = "";
  $("choose").disabled = false;
  if (token !== "") await readFiles();
});
$("cancel").addEventListener("click", () => {
  cancelled = true;
  uploadRequest?.abort();
});
window.addEventListener("beforeunload", (event) => {
  if (!$("upload").hidden) event.preventDefault();
});

// Signing in and out.

$("show-password").addEventListener("change", (event) => {
  $("password").type = event.target.checked ? "text" : "password";
});
$("sign-in").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.target.querySelector("button");
  button.disabled = true;
  try {
    const state = await api("POST", "sign-in", { password: $("password").value });
    $("password").value = "";
    $("password").type = "password";
    $("show-password").checked = false;
    await showStation(state);
    $("on-air-title").tabIndex = -1;
    $("on-air-title").focus();
  } catch (error) {
    problem("sign-in-problem", error.message);
    $("password").focus();
  } finally {
    button.disabled = false;
  }
});
$("sign-out").addEventListener("click", async () => {
  try {
    await api("POST", "sign-out");
    showSignIn();
  } catch (error) {
    if (error.code !== "signed-out") problem("page-problem", error.message);
  }
});

const refresh = () => {
  if (token !== "" && document.visibilityState === "visible") readPlaying();
};
setInterval(refresh, REFRESH_MS);
document.addEventListener("visibilitychange", refresh);

$("station").textContent = location.hostname;
try {
  const state = await api("GET", "state");
  if (state.signedIn) await showStation(state);
  else showSignIn();
} catch (error) {
  problem("page-problem", error.message);
}
