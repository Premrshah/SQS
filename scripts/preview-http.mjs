export function previewRequestAllowed(headers, origin) {
  const { host } = new URL(origin);
  return headers.host === host
    && (!headers.origin || headers.origin === origin)
    && (!headers['sec-fetch-site'] || ['same-origin', 'none'].includes(headers['sec-fetch-site']));
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

export function previewBanner(members, selectedId, nonce) {
  const options = members.map((member, index) =>
    `<option value="${index}"${member.id === selectedId ? ' selected' : ''}>${escapeHTML(member.name)}</option>`).join('');
  return `<aside style="background:#ffe500;color:#0c0c0b;padding:8px 18px;font:13px/1.5 Helvetica,Arial,sans-serif;text-align:center">
    <strong>LOCAL PREVIEW</strong> · Fictional data · Viewing as
    <select aria-label="Preview member" id="preview-member" style="font:inherit;color:#0c0c0b;background:#ffe500;border:1px solid #0c0c0b">${options}</select>
    <script nonce="${escapeHTML(nonce)}">
      document.getElementById('preview-member').addEventListener('change', function () {
        location.href = '/__preview/as/' + this.value + '?return=' + encodeURIComponent(location.pathname + location.hash);
      });
    </script>
  </aside>`;
}
