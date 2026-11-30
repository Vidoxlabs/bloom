import { node } from './coding-view.js';

export function initWorkspaceChrome() {
  const root = document.documentElement;
  const theme = document.getElementById('workspace-theme');
  const navigation = document.getElementById('workspace-navigation');
  const toggle = document.getElementById('navigation-toggle');
  const narrow = matchMedia('(max-width: 48rem)');
  const preferences = new Set(['system', 'dark', 'light']);
  const preference = localStorage.getItem('vibloom.theme');
  theme.value = preferences.has(preference) ? preference : 'system';
  root.dataset.theme = theme.value;
  theme.onchange = () => {
    root.dataset.theme = theme.value;
    localStorage.setItem('vibloom.theme', theme.value);
  };

  const setExpanded = (expanded) => {
    toggle.setAttribute('aria-expanded', String(expanded));
    navigation.hidden = !expanded;
  };
  const syncNavigation = () => {
    toggle.hidden = !narrow.matches;
    setExpanded(!narrow.matches);
  };
  toggle.onclick = () => setExpanded(navigation.hidden);
  navigation.addEventListener('keydown', event => {
    if (event.key === 'Escape' && narrow.matches && !event.defaultPrevented) {
      setExpanded(false);
      toggle.focus();
    }
  });
  narrow.addEventListener('change', syncNavigation);
  syncNavigation();
}

export function approvalCard({ id, title, detail, options, setting, toolId }, onChoose, dom = document) {
  const card = node('article', null, 'approval', dom);
  const heading = node('h2', 'Approval needed', 'approval-status', dom);
  const summary = node('p', title, 'approval-title', dom);
  const explanation = node('p', null, 'approval-setting', dom);
  const actions = node('div', null, 'approval-actions', dom);
  const [firstLine, ...rest] = (detail ?? '').split('\n');
  const settingInDetail = firstLine.includes('settings.autonomy');
  const actionDetail = settingInDetail ? rest.join('\n') : detail;
  heading.id = 'approval-title-' + id;
  summary.id = 'approval-action-' + id;
  explanation.id = 'approval-setting-' + id;
  card.setAttribute('aria-labelledby', heading.id + ' ' + summary.id);
  card.setAttribute('aria-describedby', explanation.id);
  explanation.textContent = setting ?? (settingInDetail ? firstLine : toolId === 'demo-read' ? 'Scripted demo approval' : 'The active adapter requested approval.');
  card.append(heading, summary, explanation);
  let returnFocus = false;
  if (actionDetail) card.append(node('pre', actionDetail, 'approval-detail', dom));
  for (const option of options) {
    let label = option.label;
    if (option.kind === 'reject_once') label = 'Refuse';
    if (option.kind === 'allow_always') label = 'Allow always';
    const button = node('button', label, option.kind === 'allow_once' ? 'primary' : 'quiet', dom);
    button.type = 'button';
    button.onclick = async () => {
      returnFocus = actions.contains(dom.activeElement);
      for (const action of actions.children) action.disabled = true;
      try { await onChoose(option.id); }
      catch {
        for (const action of actions.children) action.disabled = false;
        if (returnFocus && dom.activeElement === dom.body) button.focus();
      }
    };
    actions.append(button);
  }
  card.append(actions);
  const hasChoiceFocus = () => actions.contains(dom.activeElement) || (returnFocus && dom.activeElement === dom.body);
  return { card, heading, actions, hasChoiceFocus };
}
