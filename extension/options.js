import { getSettings, saveSettings, buildName, DEFAULTS } from './lib/common.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
let settings;

function toast(text, err = false) {
  const t = $('#toast');
  t.textContent = text;
  t.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.className = 'toast'), 1800);
}

function example() {
  $('#example').textContent = buildName($('#template').value || DEFAULTS.template, {
    site: 'tiktok.com', title: 'Criativo gancho 03', fileName: 'v09044g40000.mp4', n: 1, quality: '1080p',
  }) + '.mp4';
}

async function init() {
  settings = await getSettings();
  for (const el of $$('[data-k]')) {
    const k = el.dataset.k;
    if (el.type === 'checkbox') el.checked = !!settings[k];
    else el.value = String(settings[k] ?? '');
    const save = async () => {
      let v = el.type === 'checkbox' ? el.checked : el.value;
      if ('num' in el.dataset) v = Number(v);
      if (k === 'cdnUrl') v = String(v).trim().replace(/\/+$/, '');
      settings = await saveSettings({ [k]: v });
      if (k === 'template') example();
      toast('Salvo');
    };
    el.addEventListener(el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'change', save);
    if (k === 'template') el.addEventListener('input', example);
  }
  example();

  $$('[data-var]').forEach((b) => (b.onclick = () => {
    const t = $('#template');
    const pos = t.selectionStart ?? t.value.length;
    t.value = t.value.slice(0, pos) + b.dataset.var + t.value.slice(t.selectionEnd ?? pos);
    t.focus();
    t.dispatchEvent(new Event('change'));
    example();
  }));

  $('#cdnTest').onclick = async () => {
    const url = $('#cdnUrl').value.trim().replace(/\/+$/, '');
    const st = $('#cdnStatus');
    st.textContent = 'testando…';
    st.style.color = '';
    try {
      const r = await fetch(url + '/api/list', { headers: { 'x-upload-password': $('#cdnPassword').value } });
      if (r.status === 401) throw new Error('senha incorreta');
      if (!r.ok) throw new Error('erro ' + r.status);
      const list = await r.json();
      st.textContent = `● conectado · ${list.length} vídeos no CDN`;
      st.style.color = 'var(--ok)';
    } catch (e) {
      st.textContent = '● ' + (e.message.includes('fetch') ? 'endereço não respondeu' : e.message);
      st.style.color = 'var(--err)';
    }
  };

  const cmds = await chrome.commands.getAll();
  const names = { _execute_action: 'Abrir o Baixador', 'download-main': 'Baixar o vídeo principal da aba', 'toggle-collect': 'Começar ou parar a coleta' };
  $('#shortcuts').innerHTML = cmds.map((c) => `<div><span>${names[c.name] || c.description}</span><span>${
    c.shortcut ? c.shortcut.split('+').map((k) => `<kbd>${k}</kbd>`).join(' + ') : '<span class="muted">sem atalho</span>'}</span></div>`).join('');
  $('#editShortcuts').onclick = () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
}
init();
