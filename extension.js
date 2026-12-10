// Shows an iOS simulator in a VS Code view. Screen: H.264 from `sim-video`, decoded in hardware by the webview
// (WebCodecs) and drawn on a canvas. Input: live touches, keys and buttons over idb_companion's HID stream.
// Also in editor tabs, one simulator each. Title bar: simulator picker, Reconnect, Open in New Tab. Under the screen: Home, Lock, Stop. Docs: README.md
const vscode = require('vscode');
const crypto = require('crypto');
const sim = require('./sim');

let context;
let sidebar = null; // the side bar view's viewer, while the view exists
const tabs = new Set(); // viewers in editor tabs: { ...viewer, panel }

// What the Command Palette acts on: the tab in front, else the side bar.
const current = () => [...tabs].find((t) => t.panel.active) || sidebar;
const syncContext = () => vscode.commands.executeCommand('setContext', 'iosSim.on', !!current() && current().on);

// The quick pick of simulators: running ones first; choosing a shut-down one boots it (the caller does that).
async function chooseDevice(current, placeHolder) {
  let devices;
  try {
    devices = await sim.listDevices();
  } catch (e) {
    return vscode.window.showErrorMessage(`Couldn't list simulators: ${e.message}`);
  }
  if (!devices.length) return vscode.window.showInformationMessage('No iOS simulators found. Add one in Xcode: Window > Devices and Simulators.');
  const item = (d) => ({
    label: `$(${d.udid === current ? 'check' : d.booted ? 'device-mobile' : 'circle-outline'}) ${d.name}`,
    description: `iOS ${d.ios}`,
    device: d,
  });
  const group = (label, list) => (list.length ? [{ label, kind: vscode.QuickPickItemKind.Separator }, ...list.map(item)] : []);
  const pick = await vscode.window.showQuickPick(
    [...group('Running', devices.filter((d) => d.booted)), ...group('Shut down (choosing one boots it)', devices.filter((d) => !d.booted))],
    { placeHolder, matchOnDescription: true },
  );
  return pick && pick.device;
}

// One simulator shown in one webview (the side bar view or an editor tab), with its own session.
// label(device or null): say which simulator it shows. remember(udid): it went live on udid.
// taken(udid): the tab that has that simulator and so keeps it from this viewer, if any.
// fallback: if udid isn't running, show the first running simulator instead (the side bar); tabs stay on theirs.
function createViewer(webview, { udid = null, label, remember = () => {}, taken = () => null, fallback = true }) {
  let session = null; // { device, screen, companion, video, videoToken }
  let state = null; // last {type: 'state'} sent, re-sent when the page (re)loads
  let stoppedByUser = false;
  let showing = udid; // udid of the simulator shown last
  let closed = false;
  let shown = true;

  const post = (m) => !closed && webview.postMessage(m);
  const toast = (text) => post({ type: 'toast', text });
  function setState(name, extra = {}) {
    post((state = { type: 'state', state: name, udid: showing, ...extra })); // the page keeps udid, to restore a tab
    syncContext();
  }

  function stop() {
    const s = session;
    session = null;
    if (s) s.videoToken = null, s.companion && s.companion.close(), s.video && s.video.close();
  }

  // The screen stream for session s. Restarted on its own when the page reloads, since a new decoder needs a keyframe
  // and an idle simulator sends no frames at all.
  async function startVideo(s) {
    const token = (s.videoToken = {}); // only the newest start may post frames or keep its process
    const mine = () => session === s && s.videoToken === token;
    if (s.video) s.video.close(), (s.video = null);
    const v = await sim.startVideo(s.device.udid, {
      onConfig: (c) => mine() && post({ type: 'config', ...c }),
      onFrame: (data, key) => mine() && post({ type: 'frame', key, data: new Uint8Array(data) }),
      onExit: (e) => mine() && fail(s, e),
    });
    if (!mine()) return v.close();
    s.video = v;
  }

  function fail(s, e) {
    if (session !== s) return;
    stop();
    setState('error', { text: e.message });
  }

  // Shows `udid` if it's booted, else (with fallback) the first booted simulator no tab has.
  async function connect(udid = showing) {
    stop();
    stoppedByUser = false;
    if (closed) return;
    let devices;
    try {
      devices = await sim.listDevices();
    } catch (e) {
      return setState('error', { text: `Couldn't list simulators: ${e.message}` });
    }
    if (closed || session) return; // closed, or a newer connect() took over
    const found = devices.find((d) => d.udid === udid);
    const wanted = found && found.booted && found;
    if (wanted && taken(wanted.udid)) return label(null), setState('intab', { name: wanted.name });
    if (!wanted && !fallback)
      return label(found || null), setState('error', { text: found ? `${found.name} isn't running.` : "This simulator isn't available any more." });
    const device = wanted || devices.find((d) => d.booted && !taken(d.udid));
    label(device || null);
    if (!device) return setState(devices.some((d) => d.booted) ? 'intab' : 'none');

    const s = (session = { device });
    setState('connecting', { text: `Connecting to ${device.name}…` });
    try {
      const companion = await Promise.all([
        sim.startCompanion(device.udid, { onExit: (e) => fail(s, e), onError: (e) => session === s && toast(e.message) }),
        startVideo(s),
      ]).then(([c]) => c);
      if (session !== s) return companion.close();
      s.companion = companion;
      s.screen = companion.screen;
    } catch (e) {
      return fail(s, e);
    }
    showing = device.udid;
    remember(showing);
    setState('live');
  }

  async function pick() {
    const d = await chooseDevice(session && session.device.udid, 'Choose a simulator');
    if (!d || closed) return;
    const tab = taken(d.udid);
    if (tab) return tab.panel.reveal();
    if (!d.booted) {
      stop();
      setState('connecting', { text: `Booting ${d.name}…` });
      try {
        await sim.boot(d.udid);
      } catch (e) {
        return setState('error', { text: e.message });
      }
    }
    connect(d.udid);
  }

  // Hardware button: press and release. double: press twice (a double-press of Home opens the app switcher).
  function button(name, double) {
    const c = session && session.companion;
    if (!c) return;
    const code = sim.BUTTON[name];
    const tap = (t) => (setTimeout(() => c.send(sim.HID.button(code, true)), t), setTimeout(() => c.send(sim.HID.button(code, false)), t + 60));
    tap(0);
    if (double) tap(180);
  }

  // Stop: ends the stream and input; the simulator keeps running.
  function stopByUser() {
    stop();
    stoppedByUser = true;
    setState('stopped');
  }

  // Cmd+key in the simulator. After a copy or cut, the simulator's pasteboard goes to the Mac's clipboard.
  const CMD = 227; // Left GUI
  function command(usage, copied) {
    const s = session;
    if (!s || !s.companion) return;
    for (const [code, down] of [[CMD, true], [usage, true], [usage, false], [CMD, false]]) s.companion.send(sim.HID.key(code, down));
    if (copied)
      setTimeout(() => sim.pbpaste(s.device.udid).then((t) => t && vscode.env.clipboard.writeText(t), () => {}), 300);
  }

  async function onMessage(m) {
    const s = session;
    switch (m.type) {
      case 'hello': // the page (re)loaded: it needs the state, and a fresh decoder config and keyframe
        if (s) return post(state), startVideo(s).catch((e) => fail(s, e));
        return stoppedByUser ? post(state) : connect();
      case 'touch': // x, y: 0..1 across the screen
        return s && s.companion && s.companion.send(sim.HID.touch(m.x * s.screen.w, m.y * s.screen.h, m.phase !== 'up'));
      case 'key':
        return s && s.companion && s.companion.send(sim.HID.key(m.usage, m.down));
      case 'command':
        return command(m.usage, m.copied);
      case 'paste': {
        if (!s || !s.companion) return;
        try {
          await sim.pbcopy(s.device.udid, await vscode.env.clipboard.readText());
        } catch (e) {
          return toast(`Paste: ${e.message}`);
        }
        return command(25); // V
      }
      case 'button': // the bar under the screen, or a home-indicator swipe
        return button(m.name === 'LOCK' ? 'LOCK' : 'HOME', m.double);
      case 'stop':
        return stopByUser();
      case 'retry':
      case 'start':
        return connect();
      case 'pick':
        return pick();
      case 'reveal': {
        const tab = taken(showing);
        return tab && tab.panel.reveal();
      }
      case 'stats': // the page's decode stats; check.js and README "Check" use them
        if (process.env.SIM_VIEWER_STATS) require('fs').appendFileSync(process.env.SIM_VIEWER_STATS, JSON.stringify(m) + '\n');
    }
  }

  // Hidden: stop, so nothing runs in the background. Shown again: the page reloads and says hello.
  const visible = (yes) => ((shown = yes) ? !session && !stoppedByUser && connect() : stop());
  // Show udid from now on: right away if visible, else when shown again.
  const show = (udid) => ((showing = udid), (stoppedByUser = false), shown ? connect() : stop());
  const close = () => ((closed = true), stop());
  const sub = webview.onDidReceiveMessage(onMessage);
  return {
    connect, pick, button, stopByUser, visible, show,
    get on() { return !!session; },
    get waiting() { return !!state && state.state === 'intab'; },
    get udid() { return session ? session.device.udid : showing; },
    close: () => (close(), sub.dispose()),
  };
}

// A new editor tab showing one simulator, or the tab that already shows it.
async function openTab() {
  const d = await chooseDevice(null, 'Open a simulator in a new tab');
  if (!d) return;
  const open = () => [...tabs].find((t) => t.udid === d.udid);
  if (open()) return open().panel.reveal();
  if (!d.booted)
    try {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Booting ${d.name}…` }, () => sim.boot(d.udid));
    } catch (e) {
      return vscode.window.showErrorMessage(e.message);
    }
  if (open()) return open().panel.reveal(); // opened again while it booted
  addTab(vscode.window.createWebviewPanel('iosSim.panel', d.name, vscode.ViewColumn.Beside, webviewOptions()), d.udid);
  if (sidebar && sidebar.udid === d.udid) sidebar.connect(); // give it up now, so two never connect to one simulator
}

// A tab: a new one, or one VS Code restores after a reload (udid: from the page's saved state).
function addTab(panel, udid) {
  panel.webview.options = webviewOptions();
  panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'images', 'icon.png');
  const t = Object.assign(
    createViewer(panel.webview, {
      udid,
      fallback: false,
      label: (dev) => (panel.title = dev ? dev.name : 'iOS Simulator'),
      // A simulator in a tab leaves the side bar; one the tab moved off goes back to it.
      remember: (u) => sidebar && (sidebar.udid === u || sidebar.waiting) && sidebar.connect(),
      taken: (u) => [...tabs].find((o) => o !== t && o.udid === u),
    }),
    { panel },
  );
  tabs.add(t);
  const sub = panel.onDidChangeViewState(() => (t.visible(panel.visible), syncContext()));
  panel.onDidDispose(() => {
    tabs.delete(t);
    t.close();
    sub.dispose();
    // Its simulator comes back to the side bar.
    if (sidebar) sidebar.show(t.udid);
    else context.globalState.update('udid', t.udid);
    syncContext();
  });
  panel.webview.html = html(panel.webview);
}

const webviewOptions = () => ({ enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')] });

function html(webview) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const media = (f) => webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'media', f));
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${media('view.css')}">
</head><body>
<div id="stage">
  <canvas id="screen" tabindex="0" aria-label="Simulator screen. Click to touch, drag to swipe, type when focused." hidden></canvas>
  <div id="controls" role="toolbar" aria-label="Simulator" hidden></div>
  <div id="card" role="status"></div>
  <div id="toast" role="alert" hidden></div>
</div>
<script nonce="${nonce}" src="${media('view.js')}"></script>
</body></html>`;
}

exports.activate = (ctx) => {
  context = ctx;
  const reg = (id, f) => vscode.commands.registerCommand(id, f);
  const on = (f) => () => current() && f(current());
  ctx.subscriptions.push(
    vscode.window.registerWebviewViewProvider('iosSim.view', {
      resolveWebviewView(v) {
        v.webview.options = webviewOptions();
        const me = createViewer(v.webview, {
          udid: ctx.globalState.get('udid', null),
          label: (d) => (v.description = d ? `${d.name} · iOS ${d.ios}` : ''),
          remember: (udid) => ctx.globalState.update('udid', udid),
          taken: (udid) => [...tabs].find((t) => t.udid === udid),
        });
        sidebar = me;
        const sub = v.onDidChangeVisibility(() => me.visible(v.visible));
        v.onDidDispose(() => {
          if (sidebar === me) sidebar = null;
          me.close();
          sub.dispose();
        });
        v.webview.html = html(v.webview);
      },
    }),
    vscode.window.registerWebviewPanelSerializer('iosSim.panel', {
      deserializeWebviewPanel: async (panel, saved) => addTab(panel, saved && saved.udid),
    }),
    reg('iosSim.open', () => vscode.commands.executeCommand('iosSim.view.focus')),
    reg('iosSim.openTab', openTab),
    reg('iosSim.pick', on((v) => v.pick())),
    reg('iosSim.home', on((v) => v.button('HOME'))),
    reg('iosSim.lock', on((v) => v.button('LOCK'))),
    reg('iosSim.reload', on((v) => v.connect())),
    reg('iosSim.stop', on((v) => v.stopByUser())),
    reg('iosSim.start', on((v) => v.connect())),
    // The side bar's own title buttons: always the side bar, even while a tab is in front.
    reg('iosSim.sidebarPick', () => sidebar && sidebar.pick()),
    reg('iosSim.sidebarReload', () => sidebar && sidebar.connect()),
    { dispose: () => (sidebar && sidebar.close(), tabs.forEach((t) => t.close())) },
  );
};
exports.deactivate = () => (sidebar && sidebar.close(), tabs.forEach((t) => t.close()));
