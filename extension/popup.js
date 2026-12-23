import { site } from './protocol.js';

const ru = /^ru(?:-|$)/i.test(navigator.language);
document.documentElement.lang = ru ? 'ru' : 'en';
const text = ru ? {
  loading: 'Проверка…', idle: 'Не подключено', pending: 'Ждём команду', connected: 'Подключено', error: 'Ошибка',
  current: 'Проверьте адрес вкладки', same: 'Текущая вкладка', other: 'Другая вкладка', unknown: 'Вкладка сеанса',
  privacy: 'Текст страницы, подписи, состояния и варианты списков попадут в чат DSH и к модели.',
  readOnly: 'По умолчанию — только чтение', control: 'Разрешить нажатия и заполнение полей',
  before: 'Для управления после подключения выберите другую вкладку в этом же окне.',
  start: 'Дать доступ на 15 мин', read: 'Только чтение', write: 'Чтение, нажатия и заполнение полей',
  command: 'Одноразовая команда • 2 мин', codeTime: 'Команда действует ещё', sessionTime: 'Доступ действует ещё',
  instructions: 'Выполните строку в нужном чате DSH как команду, не как сообщение.',
  background: 'Для управления перейдите на другую вкладку в этом же окне.',
  copy: 'Скопировать команду', copied: 'Команда скопирована', manual: 'Скопируйте выделенную команду вручную.',
  stop: 'Остановить доступ', cancel: 'Отменить подключение', keepOpen: 'Закрытие этого окна не отменяет доступ.',
  restricted: 'Откройте расширение на вкладке с HTTPS. HTTP допустим только для localhost и 127.0.0.1.',
  private: 'Доступ в режиме инкогнито запрещён. Откройте сайт в обычном окне.',
  inaccessible: 'Нет доступа к вкладке. Откройте нужный сайт и снова нажмите значок расширения.',
  unavailable: 'Не удалось связаться с DSH. Проверьте, что DSH запущен и плагин включён.',
  expired: 'Срок действия истёк. Подключите вкладку заново.', lost: 'Связь потеряна. Подключите вкладку заново.',
  changed: 'Вкладка изменилась. Проверьте адрес и подключите её заново.', denied: 'В доступе отказано. Проверьте разрешения расширения для сайта.',
} : {
  loading: 'Checking…', idle: 'Not connected', pending: 'Awaiting command', connected: 'Connected', error: 'Error',
  current: 'Check the tab address', same: 'Current tab', other: 'Another tab', unknown: 'Session tab',
  privacy: 'Page text, labels, control states and list options go to the DSH chat and the model.',
  readOnly: 'Read-only by default', control: 'Allow clicks and form filling',
  before: 'To allow changes, switch to another tab in this window after connecting.',
  start: 'Allow access for 15 minutes', read: 'Read-only', write: 'Reading, clicks and form filling',
  command: 'One-time command • 2 minutes', codeTime: 'Command time left:', sessionTime: 'Access time left:',
  instructions: 'Run this line as a command in the intended DSH chat, not as a regular message.',
  background: 'To allow changes, switch to another tab in this window.',
  copy: 'Copy command', copied: 'Command copied', manual: 'Copy the selected command manually.',
  stop: 'Stop access', cancel: 'Cancel connection', keepOpen: 'Closing this popup does not revoke access.',
  restricted: 'Open the extension on an HTTPS tab. HTTP is allowed only on localhost and 127.0.0.1.',
  private: 'Incognito tabs are not supported. Open the site in a regular window.',
  inaccessible: 'Cannot access this tab. Open the site and click the extension icon again.',
  unavailable: 'Cannot reach DSH. Check that DSH is running and the plugin is enabled.',
  expired: 'Time expired. Connect the tab again.', lost: 'Connection lost. Connect the tab again.',
  changed: 'The tab changed. Check its address and reconnect.', denied: 'Access denied. Check extension permissions for this site.',
};

const byId = id => document.getElementById(id);
for (const node of document.querySelectorAll('[data-text]')) node.textContent = text[node.dataset.text];
const command = byId('command');
const control = byId('control');
const start = byId('start');
const stop = byId('stop');
const copy = byId('copy');
const statusLabel = byId('status');
statusLabel.textContent = text.loading;
let target;
let expires;
let timer;
let revision = 0;

// Не пересоздаём текст и не повторяем объявления для скринридера при опросе.
function show(id, value) {
  const node = byId(id);
  if (node.textContent !== value) node.textContent = value;
}

// Из URL вкладки используем только схему, хост и порт, без пути и параметров.
function inspectTab(tab) {
  if (tab?.incognito) return { error: text.private };
  if (!Number.isInteger(tab?.id) || tab.id < 0 || !tab.url) return { error: text.inaccessible };
  const origin = site(tab.url);
  return origin ? { tabId: tab.id, origin } : { error: text.restricted };
}

// Согласие на управление относится только к проверенному адресу и одной вкладке.
function render(result, tab) {
  const focused = document.activeElement;
  const pending = result.state === 'pending';
  const active = pending || result.state === 'connected';
  const next = active ? null : inspectTab(tab);
  if (next?.tabId !== target?.tabId || next?.origin !== target?.origin) control.checked = false;
  target = next;
  byId('before').hidden = !control.checked;
  const other = active && tab?.id != null && tab.id !== result.tabId;
  const state = next?.error ? 'error' : result.state;
  statusLabel.dataset.state = state;
  show('status', text[state]);
  show('error', next?.error || (state === 'error' ? text[result.error] || text.unavailable : ''));
  byId('site').hidden = byId('privacy').hidden = Boolean(next?.error);
  show('tab', !active ? text.current : other ? text.other : tab ? text.same : text.unknown);
  byId('tab').classList.toggle('other', other);
  show('origin', (active ? result.origin : next.origin) || '');
  byId('setup').hidden = active || Boolean(next?.error);
  byId('session').hidden = !active;
  byId('pair').hidden = !pending;
  show('mode', result.control ? text.write : text.read);
  byId('background').hidden = !result.control || other;
  show('stop', pending ? text.cancel : text.stop);
  show('deadline', pending ? text.codeTime : text.sessionTime);
  const value = pending ? result.command ?? (expires === result.expires ? command.value : '') : '';
  expires = result.expires;
  const seconds = Math.max(0, Math.ceil((expires - Date.now()) / 1000));
  show('remaining', active ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '');
  if (command.value !== value) {
    command.value = value;
    show('feedback', '');
  }
  copy.disabled = !value || !seconds;
  if (focused?.closest('[hidden]')) statusLabel.focus();
}

// Действие пользователя имеет приоритет над уже отправленным запросом статуса.
async function request(message) {
  const current = ++revision;
  clearTimeout(timer);
  const changing = message.action !== 'status';
  if (changing) start.disabled = control.disabled = stop.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage(message);
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
    if (current !== revision) return;
    render(result, tab);
    if (message.action === 'start' && result.state === 'pending') copy.focus();
  } catch {
    if (current !== revision) return;
    statusLabel.dataset.state = 'error';
    show('status', text.error);
    show('error', text.unavailable);
  } finally {
    if (current === revision) {
      start.disabled = control.disabled = stop.disabled = false;
      if (changing && !byId('setup').hidden) start.focus();
      timer = setTimeout(() => request({ action: 'status' }), 1000);
    }
  }
}

control.addEventListener('change', () => { byId('before').hidden = !control.checked; });
start.addEventListener('click', () => {
  if (target?.origin) request({ action: 'start', tabId: target.tabId, origin: target.origin, control: control.checked });
});
stop.addEventListener('click', () => request({ action: 'stop' }));
command.addEventListener('focus', () => command.select());
copy.addEventListener('click', async () => {
  const value = command.value;
  if (!value || Date.now() >= expires) return;
  try {
    await navigator.clipboard.writeText(value);
    if (command.value !== value) return;
    byId('feedback').classList.remove('manual');
    show('feedback', text.copied);
  } catch {
    if (command.value !== value) return;
    command.focus();
    command.select();
    byId('feedback').classList.add('manual');
    show('feedback', text.manual);
  }
});
request({ action: 'status' });
