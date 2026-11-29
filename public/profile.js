import { button, element, externalLink, requestJSON, setBusy, showMessage, updateCard } from './catalog-client.js';

const byId = id => document.getElementById(id);
let profile;
let key;
let loadingController;
let draftId;
let projectRevision;

function profileRequest(path, query = {}, signal) {
  return requestJSON(path, { query: { key, ...query }, signal });
}

function showNotice(message) {
  showMessage(byId('notice'), message);
}

function card(update, legacy) {
  const current = profile;
  const field = legacy ? 'legacyUpdates' : 'updates';
  return updateCard(update, {
    editable: current.canEdit,
    label: legacy ? 'Earlier update' : 'Progress note',
    onChange(replacement) {
      if (profile !== current) return;
      current[field] = replacement
        ? current[field].map(item => item.id === update.id ? replacement : item)
        : current[field].filter(item => item.id !== update.id);
      showFeedEmptyState();
      showNotice(replacement ? 'Update saved.' : 'Update deleted.');
    },
  });
}

function showFeedEmptyState() {
  byId('feed-empty').hidden = profile.updates.length > 0;
  byId('feed-empty').textContent = profile.project
    ? 'No updates yet. Every project starts somewhere.'
    : 'Project updates will appear here.';
}

function renderFeeds() {
  byId('feed').replaceChildren(...profile.updates.map(update => card(update, false)));
  byId('legacy').replaceChildren(...profile.legacyUpdates.map(update => card(update, true)));
  byId('load-more').hidden = !profile.next;
  showFeedEmptyState();
}

function renderProject() {
  const info = byId('project-info');
  const actions = byId('project-actions');
  info.replaceChildren();
  actions.replaceChildren();
  actions.hidden = false;

  if (!profile.projectsAvailable) {
    info.append(element('p', 'quiet empty', 'Project sections are not available yet.'));
  } else if (!profile.project) {
    info.append(element('p', 'quiet empty', profile.canEdit
      ? 'What are you working on? Give your SQS project a home.'
      : 'This member hasn’t added their SQS project yet.'));
  } else {
    const project = profile.project;
    info.append(element('p', 'eyebrow', 'Currently building'), element('h3', '', project.title));
    if (project.description) info.append(element('p', 'copy', project.description));
    const links = element('div', 'links');
    for (const link of project.links) links.append(externalLink(link.label, link.url));
    info.append(links);
  }

  if (profile.canEdit) {
    actions.append(button(profile.project ? 'Edit project' : 'Set up your project', openProject,
      profile.project ? '' : 'primary'));
  }
  byId('add-update').hidden = !(profile.canEdit && profile.project) || !byId('compose').hidden;
  showFeedEmptyState();
}

function renderProfile() {
  const person = profile.person;
  document.title = person.name + ' · SQS Catalog';
  byId('name').textContent = person.name;
  byId('handle').textContent = person.discord ? '@' + person.discord : '';
  byId('facts').textContent = [person.age ? person.age + ' years old' : '', person.grade, person.location]
    .filter(Boolean).join(' · ');
  byId('owner').hidden = !person.you;
  byId('personal-edit').hidden = !person.you;
  byId('subjects').replaceChildren(...person.subjects.map(subject => element('span', 'tag', subject)));
  byId('contact').replaceChildren(...person.contact.map(item =>
    element('span', '', (item.label ? item.label + ': ' : '') + item.value)));
  byId('intro').textContent = person.intro;
  const links = byId('about-links');
  links.replaceChildren(...person.links.map(link => externalLink(link.label, link.url)));
  if (person.profileUrl) links.append(externalLink('Add friend on Discord', person.profileUrl));
  if (person.introUrl) links.append(externalLink('Original introduction', person.introUrl));
  renderProject();
  renderFeeds();
  byId('profile').hidden = false;
  byId('loading').hidden = true;
}

async function loadProfile() {
  loadingController?.abort();
  loadingController = new AbortController();
  const { signal } = loadingController;
  key = location.hash.slice(1);
  profile = null;
  byId('profile').hidden = true;
  byId('project-form').hidden = true;
  byId('compose').hidden = true;
  byId('update-text').value = '';
  byId('loading').hidden = false;
  byId('loading').textContent = 'Loading profile…';
  showNotice('');
  if (!/^[0-9a-f]{64}$/.test(key)) {
    byId('loading').textContent = 'This profile is unavailable. Choose a member from the catalog.';
    return;
  }
  try {
    const result = await profileRequest('/api/profile', {}, signal);
    if (signal.aborted) return;
    profile = result;
    renderProfile();
  } catch (error) {
    if (!signal.aborted) byId('loading').textContent = error.message;
  }
}

function openProject() {
  const project = profile.project;
  projectRevision = project?.revision || 0;
  byId('project-title').value = project?.title || '';
  byId('project-description').value = project?.description || '';
  byId('project-links').value = project?.links.map(link => link.url).join('\n') || '';
  showMessage(byId('project-error'));
  byId('project-form').hidden = false;
  byId('project-actions').hidden = true;
  byId('project-title').focus();
}

function closeProject() {
  byId('project-form').hidden = true;
  byId('project-actions').hidden = false;
  byId('project-actions').querySelector('button')?.focus();
}

async function saveProject(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const current = profile;
  setBusy(form, true);
  showMessage(byId('project-error'));
  try {
    const result = await requestJSON('/api/me/project', {
      method: 'POST',
      body: {
        title: byId('project-title').value,
        description: byId('project-description').value,
        links: byId('project-links').value.split('\n').map(line => line.trim()).filter(Boolean),
        revision: projectRevision,
      },
    });
    if (profile !== current) return;
    current.project = result.project;
    byId('project-form').hidden = true;
    renderProject();
    closeProject();
    showNotice('Project saved.');
  } catch (error) {
    if (profile === current) showMessage(byId('project-error'), error.message);
  } finally {
    setBusy(form, false);
  }
}

function openComposer() {
  draftId = crypto.randomUUID();
  byId('compose').hidden = false;
  byId('add-update').hidden = true;
  showMessage(byId('compose-error'));
  byId('update-text').focus();
}

function closeComposer() {
  byId('compose').hidden = true;
  byId('add-update').hidden = false;
  byId('update-text').value = '';
  showMessage(byId('compose-error'));
  byId('add-update').focus();
}

async function postUpdate(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const current = profile;
  if (!byId('update-text').value.trim()) return;
  setBusy(form, true);
  showMessage(byId('compose-error'));
  try {
    const { update } = await requestJSON('/api/me/project/updates', {
      method: 'POST', body: { text: byId('update-text').value, requestId: draftId },
    });
    if (profile !== current) return;
    if (!current.updates.some(item => item.id === update.id)) {
      current.updates.push(update);
      current.updates.sort((a, b) => b.id - a.id);
      // Insert only this post, leaving other open update editors intact.
      const following = current.updates[current.updates.indexOf(update) + 1];
      const nextCard = following ? byId('feed').querySelector('[data-update-id="' + following.id + '"]') : null;
      const node = card(update, false);
      byId('feed').insertBefore(node, nextCard);
    }
    showFeedEmptyState();
    closeComposer();
    showNotice('Project update posted.');
  } catch (error) {
    if (profile === current) showMessage(byId('compose-error'), error.message);
  } finally {
    setBusy(form, false);
  }
}

async function loadOlderUpdates(event) {
  const control = event.currentTarget;
  const current = profile;
  control.disabled = true;
  try {
    const feed = await profileRequest('/api/project-updates', { before: current.next });
    if (profile !== current) return;
    for (const update of feed.updates) {
      if (current.updates.some(item => item.id === update.id)) continue;
      current.updates.push(update);
      byId('feed').append(card(update, false));
    }
    current.next = feed.next;
    control.hidden = !feed.next;
    showFeedEmptyState();
  } catch (error) {
    if (profile === current) showNotice(error.message);
  } finally {
    control.disabled = false;
  }
}

const systemDark = matchMedia('(prefers-color-scheme: dark)');
function currentTheme() {
  return document.documentElement.dataset.theme || (systemDark.matches ? 'dark' : 'light');
}
function labelTheme() {
  byId('theme').textContent = currentTheme() === 'dark' ? 'Light mode' : 'Dark mode';
}
byId('theme').addEventListener('click', () => {
  const theme = currentTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('sqs-theme', theme); } catch { /* Storage is optional. */ }
  labelTheme();
});
systemDark.addEventListener('change', labelTheme);
labelTheme();

byId('logout').addEventListener('click', async event => {
  const control = event.currentTarget;
  control.disabled = true;
  try {
    await requestJSON('/auth/logout', { method: 'POST', body: {} });
    location.href = '/';
  } catch (error) {
    showNotice(error.message);
    control.disabled = false;
  }
});
byId('project-form').addEventListener('submit', saveProject);
byId('cancel-project').addEventListener('click', closeProject);
byId('add-update').addEventListener('click', openComposer);
byId('cancel-update').addEventListener('click', closeComposer);
byId('update-text').addEventListener('input', () => { draftId = crypto.randomUUID(); });
byId('compose').addEventListener('submit', postUpdate);
byId('load-more').addEventListener('click', loadOlderUpdates);
window.addEventListener('hashchange', loadProfile);
loadProfile();
