// Small shared browser primitives. Member content always enters the DOM as text.
export function element(tag, className = '', text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function button(text, action, className = '') {
  const control = element('button', className, text);
  control.type = 'button';
  control.addEventListener('click', action);
  return control;
}

export function externalLink(text, address) {
  let url;
  try { url = new URL(address); } catch { return element('span', '', text); }
  if (!['http:', 'https:'].includes(url.protocol)) return element('span', '', text);
  const link = element('a', '', text);
  link.href = url.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

export function showMessage(node, message = '') {
  node.textContent = message;
  node.hidden = !message;
}

export function setBusy(form, busy) {
  form.querySelectorAll('input, textarea, button').forEach(control => { control.disabled = busy; });
  form.setAttribute('aria-busy', String(busy));
}

export async function requestJSON(path, { method = 'GET', query, body, signal } = {}) {
  const headers = { 'X-Catalog-Page': '1' };
  if (query) headers['X-Catalog-Query'] = new URLSearchParams(query).toString();
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, {
    method,
    headers,
    signal,
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 401) {
    const returnTo = location.pathname + location.hash;
    if (/^\/profile#[0-9a-f]{64}$/.test(returnTo)) {
      try { sessionStorage.setItem('sqs-return', returnTo); } catch { /* Storage is optional. */ }
    }
    location.reload();
    throw new Error('Sign in again to continue.');
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(response.status === 429
      ? 'Wait a minute and try again.'
      : result.message || 'The request could not be completed. Try again.');
  }
  return result;
}

function updateText(update) {
  const paragraph = element('p', 'copy');
  let cursor = 0;
  for (const link of update.links || []) {
    paragraph.append(update.body.slice(cursor, link.start),
      externalLink(update.body.slice(link.start, link.end), link.href));
    cursor = link.end;
  }
  paragraph.append(update.body.slice(cursor));
  return paragraph;
}

// One owner-editing flow is used by both the catalog and the dedicated profile.
// Change just this card, preserving drafts in any other open editors.
export function updateCard(initial, { editable = false, label = 'Progress note', onChange = () => {} } = {}) {
  const article = element('article', 'post');
  article.dataset.updateId = initial.id;
  let update = initial;

  function render(focus = false) {
    const meta = element('div', 'post-meta');
    meta.append(element('strong', '', label), element('span', '', update.day));
    if (update.revision > 1) meta.append(element('span', '', 'Edited'));
    article.replaceChildren(meta, updateText(update));
    if (editable && update.id) {
      const actions = element('div', 'actions');
      actions.append(button('Edit', edit), button('Delete', confirmDelete));
      article.append(actions);
      if (focus) actions.firstElementChild.focus();
    }
  }

  function edit() {
    const form = element('form');
    const label = element('label', '', 'Edit update');
    const input = element('textarea');
    input.id = 'edit-update-' + update.id;
    label.htmlFor = input.id;
    input.required = true;
    input.maxLength = 4000;
    input.value = update.body;
    const issue = element('p', 'notice');
    issue.hidden = true;
    issue.setAttribute('role', 'alert');
    const actions = element('div', 'actions');
    const save = element('button', 'primary', 'Save changes');
    save.type = 'submit';
    actions.append(save, button('Cancel', () => render(true)));
    form.append(label, input, issue, actions);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!input.value.trim()) return;
      setBusy(form, true);
      showMessage(issue);
      try {
        const result = await requestJSON('/api/me/updates/' + update.id, {
          method: 'PATCH', body: { text: input.value, revision: update.revision },
        });
        update = result.update;
        render(true);
        onChange(update);
      } catch (error) {
        showMessage(issue, error.message);
        setBusy(form, false);
      }
    });
    article.replaceChildren(form);
    input.focus();
  }

  function confirmDelete() {
    const confirmation = element('div', 'confirm');
    const issue = element('p', 'notice');
    issue.hidden = true;
    issue.setAttribute('role', 'alert');
    confirmation.append(element('p', '', 'Delete this update? Its text will be removed.'));
    const actions = element('div', 'actions');
    const cancel = button('Cancel', () => render(true));
    actions.append(button('Delete update', async () => {
      setBusy(confirmation, true);
      showMessage(issue);
      try {
        await requestJSON('/api/me/updates/' + update.id, {
          method: 'DELETE', body: { revision: update.revision },
        });
        article.remove();
        onChange(null);
      } catch (error) {
        showMessage(issue, error.message);
        setBusy(confirmation, false);
      }
    }), cancel);
    confirmation.append(issue, actions);
    article.querySelector('.actions').replaceWith(confirmation);
    cancel.focus();
  }

  render();
  return article;
}
