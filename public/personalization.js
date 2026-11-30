const levelNames = ['Ask me first', 'Work alongside', 'Check in', 'Handle it', 'Run in the background'];
const levelDetails = [
  'Ask before reads and changes.',
  'Read opened folders; ask before changes.',
  'Read and write in opened folders; ask before commands.',
  'Work in opened folders; ask before external actions.',
  'Use your standing rules and budget; credentials always ask.',
];

export function personalizationView({ $, node, request, error, onAssistant, onPolicy }) {
  const panel = $('guide-personalization-panel');
  const body = $('personalization-body');
  const chip = $('autonomy-chip');
  const chipLabel = $('autonomy-label');
  const chipDescription = $('autonomy-description');
  const settings = $('workspace-settings');
  let progress = null;
  let isGuide = false;
  let settingsOpen = false;
  let busy = false;
  let requestToken = 0;

  function button(label, callback, className = 'quiet') {
    const control = node('button', label, className);
    control.type = 'button';
    control.onclick = callback;
    return control;
  }

  function renderSettings() {
    settings.hidden = !settingsOpen || !progress;
    settings.replaceChildren();
    if (settings.hidden) return;
    const heading = node('h2', 'Workspace safety');
    const summary = node(
      'p',
      progress.autonomyLevel
        ? levelDetails[progress.autonomyLevel - 1]
        : 'Starter safety: reads in an opened folder run; writes, commands, external actions, spend, and credentials ask.',
      'hint',
    );
    const choices = node('div', null, 'personalization-choices');
    for (let level = 1; level <= 5; level++) {
      const selected = progress.autonomyLevel === level;
      const option = button(`${level}. ${levelNames[level - 1]} — ${levelDetails[level - 1]}`, () => submit('level', level), selected ? 'primary' : 'quiet');
      option.setAttribute('aria-pressed', String(selected));
      choices.append(option);
    }
    const close = button('Close settings', () => {
      settingsOpen = false;
      render();
      chip.focus();
    });
    settings.append(heading, summary, choices, close);
  }

  function renderQuestion(question) {
    body.append(node('p', question.prompt, 'personalization-question'));
    if (question.id === 'own-key') {
      body.append(
        node('p', 'Keys never enter this page. For a local key-gated endpoint, run this command in a terminal (for cloud keys, add --allow-cloud with a separate --data-dir and run bloom chat --allow-cloud):', 'hint'),
        node('code', 'bloom setup --own-key', 'setup-command'),
      );
    }
    if (question.input === 'choice') {
      const choices = node('div', null, 'personalization-choices');
      for (const choice of question.choices) choices.append(button(choice.label, () => submit('answer', choice.value)));
      body.append(choices);
      return;
    }
    const form = node('form', null, 'stack');
    let read;
    if (question.input === 'multi-choice') {
      for (const choice of question.choices) {
        const label = node('label', null, 'check');
        const input = node('input');
        input.type = 'checkbox';
        input.value = choice.value;
        label.append(input, document.createTextNode(choice.label));
        form.append(label);
      }
      read = () => [...form.querySelectorAll('input:checked')].map(input => input.value);
    } else {
      const input = node('input');
      input.type = 'text';
      input.maxLength = 1024;
      input.autocomplete = 'off';
      input.required = true;
      input.setAttribute('aria-label', question.prompt);
      form.append(input);
      read = () => input.value.trim();
    }
    const send = node('button', 'Continue', 'primary');
    send.type = 'submit';
    form.onsubmit = (event) => {
      event.preventDefault();
      submit('answer', read());
    };
    form.append(node('div', null, 'form-actions'));
    form.lastChild.append(send);
    body.append(form);
  }

  function render() {
    if (!progress) {
      chip.hidden = true;
      panel.hidden = true;
      settings.hidden = true;
      return;
    }
    chip.hidden = false;
    chip.setAttribute('aria-expanded', String(settingsOpen));
    const title = progress.autonomyLevel
      ? `${levelNames[progress.autonomyLevel - 1]} · Level ${progress.autonomyLevel}`
      : 'Starter safety · Level 2';
    const detail = progress.autonomyLevel
      ? levelDetails[progress.autonomyLevel - 1]
      : 'Reads from folders you open. Other actions ask.';
    if (chipLabel && chipDescription) {
      chipLabel.textContent = title;
      chipDescription.textContent = detail;
    } else {
      chip.textContent = title;
    }
    renderSettings();

    panel.hidden = !isGuide;
    body.replaceChildren();
    if (!isGuide) return;

    if (progress.status === 'idle') {
      body.append(node('p', 'Want me to set up your own assistant, one question at a time?', 'personalization-question'));
      const actions = node('div', null, 'form-actions');
      actions.append(button('Personalize', () => submit('start'), 'primary'), button('Skip for now', () => submit('skip-all')));
      body.append(actions);
      return;
    }
    if (progress.status === 'paused' || progress.status === 'deferred') {
      body.append(node('p', progress.status === 'paused'
        ? 'Personalization is paused at your saved step.'
        : 'Personalization was skipped for now.', 'personalization-question'));
      const actions = node('div', null, 'form-actions');
      actions.append(button('Resume personalization', () => submit('resume'), 'primary'));
      body.append(actions);
      return;
    }
    if (progress.status === 'complete') {
      body.append(node('p', 'Your personal assistant is saved and ready.', 'personalization-question'));
      if (progress.terminalCommand) {
        body.append(
          node('p', 'To add a key for a local endpoint later without putting it in the browser, run (add --allow-cloud with a separate --data-dir for terminal-only cloud runs):', 'hint'),
          node('code', progress.terminalCommand, 'setup-command'),
        );
      }
      const actions = node('div', null, 'form-actions');
      actions.append(button('Personalize again', () => submit('start')));
      body.append(actions);
      return;
    }
    if (progress.status === 'active' && progress.question) {
      renderQuestion(progress.question);
      const controls = node('div', null, 'form-actions');
      controls.append(
        button('Skip this question', () => submit('skip')),
        button('Pause for later', () => submit('pause')),
        button('Skip setup', () => submit('skip-all')),
      );
      body.append(controls);
    }
  }

  async function refresh() {
    const token = ++requestToken;
    const next = await request('/api/personalization', undefined, 'GET');
    if (token !== requestToken) return null;
    progress = next;
    render();
    return next;
  }

  async function submit(action, value) {
    if (!progress || busy) return;
    busy = true;
    const token = ++requestToken;
    for (const control of [...body.querySelectorAll('button'), ...settings.querySelectorAll('button')]) {
      control.disabled = true;
    }
    error();
    try {
      const priorAssistant = progress.assistantSessionId;
      const next = await request('/api/personalization', {
        action,
        revision: progress.revision,
        step: progress.step,
        ...(value === undefined ? {} : { value }),
      });
      if (token !== requestToken) return;
      progress = next;
      if (action === 'level') {
        settingsOpen = false;
        onPolicy?.(next.policy);
      }
      render();
      (body.querySelector('input, textarea, button') ?? chip).focus();
      if (next.assistantSessionId && next.assistantSessionId !== priorAssistant) {
        await onAssistant?.(next.assistantSessionId);
      }
    } catch (failure) {
      if (token !== requestToken) return;
      error(failure.message);
      try { await refresh(); } catch { render(); }
    } finally {
      busy = false;
    }
  }

  chip.onclick = () => {
    settingsOpen = !settingsOpen;
    render();
    if (settingsOpen) settings.querySelector('button')?.focus();
  };

  return {
    refresh,
    setGuide(flag) {
      isGuide = Boolean(flag);
      render();
    },
  };
}
