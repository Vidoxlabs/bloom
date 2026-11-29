// The first-run screen: the same eight steps the terminal renders, over the same flow
// module, through the local workspace's own setup surface. Nothing is preselected,
// autonomy included: the screen opens with no level chosen and sends only what the
// person clicked or typed. The page never takes a key; an own-key route shows the one
// terminal command that runs the operating system's own prompt, and the screen watches
// readiness until the key is present.
const choiceLine = /^\s+(\d+)\)\s+(.*)$/;
const promptLine = /^(.*):\s*$/;

export function firstRunView({ $, node, request }) {
  const screen = $('first-run');
  const steps = $('first-run-steps');
  const answerForm = $('first-run-answer');
  const answerInput = $('first-run-line');
  const routeForm = $('first-run-route');
  const finished = $('first-run-finished');
  const errorText = $('first-run-error');
  let routes = [];
  let watching = false;
  let inFlight = false;

  function error(message = '') {
    errorText.textContent = message;
    errorText.hidden = !message;
  }

  // A choice belongs to the step that rendered it. Once any answer is on its way, the
  // buttons of that step are dead, so a late or double click can never speak for a
  // later step.
  function freezeChoices() {
    for (const button of steps.querySelectorAll('.choice')) button.disabled = true;
  }

  function paragraph(text, className) {
    steps.append(node('p', text, className));
  }

  function renderChoice(number, label) {
    const button = node('button', `${number}. ${label}`, 'choice');
    button.type = 'button';
    button.onclick = () => submit(number);
    steps.append(button);
  }

  function render(lines) {
    for (const line of lines) {
      const choice = choiceLine.exec(line);
      if (choice) { renderChoice(choice[1], choice[2]); continue; }
      const prompt = promptLine.exec(line);
      paragraph(line, prompt ? 'setup-prompt' : (line.startsWith('  ') ? 'setup-hint' : 'setup-step'));
    }
    steps.scrollTop = steps.scrollHeight;
  }

  async function submit(line) {
    if (inFlight) return;
    inFlight = true;
    freezeChoices();
    answerInput.value = '';
    try {
      const result = await request('/api/setup/answer', { line });
      render(result.lines ?? []);
      if (result.done) {
        answerForm.hidden = true;
        if (result.lookedAround) {
          paragraph('Setup stays unfinished. Reload the page when you are ready.', 'setup-hint');
          return;
        }
        routes = result.routes ?? [];
        if (routes.length) showRouteForm();
        else await finish();
        return;
      }
      answerInput.focus();
    } catch (failure) {
      error(failure.message);
    } finally {
      inFlight = false;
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
    error('');
    const kind = routes[0].kind;
    const fields = {
      baseURL: $('first-run-endpoint').value,
      backendModel: $('first-run-model').value
    };
    if (kind === 'api-key') fields.name = $('first-run-name').value;
    try {
      const written = await request('/api/setup/route', { kind, fields });
      routeForm.hidden = true;
      if (written.written === 'store') {
        paragraph('The key never enters this page. Run this one command in a terminal and type the key at the prompt it opens:', 'setup-prompt');
        const command = node('code', written.command, 'setup-command');
        steps.append(command);
        paragraph('This page updates as soon as the key is present.', 'setup-hint');
        await watchReady();
        return;
      }
      if (written.written === 'environment') {
        paragraph(`This machine has no credential store adapter, so the key comes from an environment variable: set ${written.envName} in your environment before a session.`, 'setup-hint');
        await finish();
        return;
      }
      await finish();
    } catch (failure) {
      error(failure.message);
    }
  }

  async function watchReady() {
    if (watching) return;
    watching = true;
    const marker = node('p', 'Waiting for the key…', 'setup-hint');
    steps.append(marker);
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      let state;
      try { state = await request('/api/setup/readiness', undefined, 'GET'); }
      catch { continue; }
      if (state.complete) { marker.remove(); await finish(); return; }
    }
  }

  async function finish() {
    const state = await request('/api/setup/readiness', undefined, 'GET');
    if (state.complete) {
      finished.hidden = false;
      finished.append(node('p', 'Setup is finished. Start Bloom again and the workspace opens.', 'setup-step'));
      return;
    }
    const missing = node('ul', null, 'setup-missing');
    for (const reason of state.reasons) missing.append(node('li', `${reason.code}: ${reason.detail}`));
    steps.append(node('p', 'Setup still has steps to finish elsewhere:', 'setup-prompt'));
    steps.append(missing);
  }

  answerForm.addEventListener('submit', (event) => {
    event.preventDefault();
    // An empty line is a real answer to the context-routes step (none); every other
    // step re-asks it, the same rule the terminal applies.
    submit(answerInput.value.trim());
  });
  routeForm.addEventListener('submit', applyRoute);

  return {
    async open() {
      screen.hidden = false;
      // The setup screen is the page: the workspace behind it stays hidden until setup
      // finishes and the person starts Bloom again.
      const workspace = document.querySelector('main.layout:not(#first-run)');
      if (workspace) workspace.hidden = true;
      const page = await request('/api/setup', undefined, 'GET');
      render(page.lines ?? []);
      if (!page.waiting && page.finished === undefined) paragraph('Reload the page to answer the step again.', 'setup-hint');
      answerInput.focus();
    }
  };
}
