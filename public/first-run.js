// The first-run screen: the same eight steps the terminal renders, over the same flow
// module, through the local workspace's own setup surface. Nothing is preselected,
// autonomy included: the screen opens with no level chosen and sends only what the
// person clicked or typed. The page never takes a key; an own-key route shows the one
// terminal command that runs the operating system's own prompt, and the screen watches
// readiness until the key is present.
const choiceLine = /^\s+(\d+)\)\s+(.*)$/;
const promptLine = /^(.*):\s*$/;
const stepLine = /^\d+\/\d+\s/;

export function firstRunView({ $, node, request }) {
  const screen = $('first-run');
  const steps = $('first-run-steps');
  const answerForm = $('first-run-answer');
  const answerInput = $('first-run-line');
  const routeForm = $('first-run-route');
  const finished = $('first-run-finished');
  const errorText = $('first-run-error');
  let routes = [];
  let activeChoices = [];
  let watching = false;
  let watchToken = 0;
  let inFlight = false;

  function error(message = '') {
    errorText.textContent = message;
    errorText.hidden = !message;
  }

  // An answer in flight pauses the current choices. A retry resumes that same group.
  // Old groups stay disabled when a later step renders or the transcript is replayed.
  function setChoicesDisabled(disabled) {
    for (const button of activeChoices) button.disabled = disabled;
  }

  function paragraph(text, className) {
    steps.append(node('p', text, className));
  }

  function renderChoice(number, label) {
    const button = node('button', `${number}. ${label}`, 'choice');
    button.type = 'button';
    button.disabled = true;
    button.onclick = () => submit(number);
    activeChoices.push(button);
    steps.append(button);
  }

  function render(lines) {
    for (const line of lines) {
      const choice = choiceLine.exec(line);
      if (choice) { renderChoice(choice[1], choice[2]); continue; }
      const prompt = promptLine.exec(line);
      if (stepLine.test(line) || (prompt && !line.startsWith(' '))) activeChoices = [];
      paragraph(line, prompt ? 'setup-prompt' : (line.startsWith('  ') ? 'setup-hint' : 'setup-step'));
    }
    steps.scrollTop = steps.scrollHeight;
  }

  async function submit(line) {
    if (inFlight) return;
    inFlight = true;
    const token = watchToken;
    error('');
    setChoicesDisabled(true);
    answerInput.value = '';
    try {
      const result = await request('/api/setup/answer', { line });
      if (token !== watchToken || screen.hidden) return;
      render(result.lines ?? []);
      if (result.done) {
        answerForm.hidden = true;
        if (result.lookedAround) {
          paragraph('Setup stays unfinished. Reload the page when you are ready.', 'setup-hint');
          return;
        }
        routes = result.routes ?? [];
        if (routes.length) showRouteForm();
        else await finish(undefined, token);
        return;
      }
      setChoicesDisabled(false);
      answerInput.focus();
    } catch (failure) {
      if (token !== watchToken || screen.hidden) return;
      error(failure.message);
      setChoicesDisabled(false);
    } finally {
      if (token === watchToken) inFlight = false;
    }
  }

  function showRouteForm() {
    const kind = routes[0].kind;
    routeForm.hidden = false;
    $('first-run-route-title').textContent =
      kind === 'api-key' ? 'Your own key' : 'A model on this machine';
    $('first-run-provider-name').hidden = kind !== 'api-key';
    if (kind === 'api-key') $('first-run-name').focus();
    else $('first-run-endpoint').focus();
  }

  async function applyRoute(event) {
    event.preventDefault();
    const token = watchToken;
    error('');
    const kind = routes[0].kind;
    const fields = {
      baseURL: $('first-run-endpoint').value,
      backendModel: $('first-run-model').value
    };
    if (kind === 'api-key') fields.name = $('first-run-name').value;
    try {
      const written = await request('/api/setup/route', { kind, fields });
      if (token !== watchToken || screen.hidden) return;
      routeForm.hidden = true;
      await resumeRoute(written, undefined, token);
    } catch (failure) {
      if (token === watchToken && !screen.hidden) error(failure.message);
    }
  }

  async function resumeRoute(written, readiness, token = watchToken) {
    if (token !== watchToken || screen.hidden) return;
    if (written.written === 'store') {
      paragraph('The key never enters this page. Run this one command in a terminal and type the key at the prompt it opens:', 'setup-prompt');
      steps.append(node('code', written.command, 'setup-command'));
      paragraph('This page updates as soon as the key is present.', 'setup-hint');
      void watchReady();
      return;
    }
    if (written.written === 'environment') {
      paragraph(`This machine has no credential store adapter, so the key comes from an environment variable: set ${written.envName} in your environment before a session.`, 'setup-hint');
    }
    await finish(readiness, token);
  }

  async function watchReady() {
    if (watching) return;
    watching = true;
    const token = watchToken;
    const marker = node('p', 'Waiting for the key…', 'setup-hint');
    steps.append(marker);
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      if (token !== watchToken || screen.hidden) { watching = false; return; }
      let state;
      try { state = await request('/api/setup/readiness', undefined, 'GET'); }
      catch { continue; }
      if (token !== watchToken || screen.hidden) { watching = false; return; }
      if (state.complete) {
        watching = false;
        finished.replaceChildren();
        marker.remove();
        await finish(state, token);
        return;
      }
    }
  }

  async function finish(state, token = watchToken) {
    if (token !== watchToken || screen.hidden) return;
    state ??= await request('/api/setup/readiness', undefined, 'GET');
    if (token !== watchToken || screen.hidden) return;
    if (state.complete) {
      finished.hidden = false;
      const back = node('button', 'Return to the workspace', 'primary');
      back.type = 'button';
      back.onclick = () => location.reload();
      finished.append(node('p', 'Setup is finished.', 'setup-step'), back);
      return;
    }
    const missing = node('ul', null, 'setup-missing');
    for (const reason of state.reasons) missing.append(node('li', `${reason.code}: ${reason.detail}`));
    steps.append(node('p', 'Setup still has steps to finish elsewhere:', 'setup-prompt'));
    steps.append(missing);
  }

  answerForm.onsubmit = (event) => {
    event.preventDefault();
    // An empty line is a real answer to the context-routes step (none); every other
    // step re-asks it, the same rule the terminal applies.
    submit(answerInput.value.trim());
  };
  routeForm.onsubmit = applyRoute;

  return {
    close() {
      watchToken += 1;
      watching = false;
      inFlight = false;
      screen.hidden = true;
    },
    async open() {
      watchToken += 1;
      const token = watchToken;
      watching = false;
      inFlight = false;
      screen.hidden = false;
      steps.replaceChildren();
      finished.replaceChildren();
      finished.hidden = true;
      routeForm.hidden = true;
      activeChoices = [];
      error();
      const workspace = document.querySelector('main.layout:not(#first-run)');
      if (workspace) workspace.hidden = true;
      let page;
      try {
        page = await request('/api/setup', undefined, 'GET');
      } catch (failure) {
        if (token !== watchToken || screen.hidden) return;
        answerForm.hidden = true;
        error(failure.message);
        return;
      }
      if (token !== watchToken || screen.hidden) return;
      render(page.lines ?? []);
      answerForm.hidden = !page.waiting;
      if (page.finished) {
        routes = page.routes ?? [];
        if (page.readiness?.complete) await finish(page.readiness, token);
        else if (page.appliedRoute) await resumeRoute(page.appliedRoute, page.readiness, token);
        else if (routes.length) showRouteForm();
        else await finish(page.readiness, token);
      } else if (page.waiting) {
        setChoicesDisabled(false);
        answerInput.focus();
      }
    }
  };
}
