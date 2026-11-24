import { api, type Stroke, type Task } from '@/lib/api';
import type { RealtimeEvent, RoomSocket } from '@/lib/realtime';

type SharedStroke = Stroke & { id?: string };

const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export function installClassTools({
  classId, token, host, socket, error,
}: {
  classId: string; token: string; host: boolean; socket: RoomSocket; error: (text: string) => void;
}) {
  const board = get('whiteboard');
  const canvas = get<HTMLCanvasElement>('board-canvas');
  const context = canvas.getContext('2d');
  const boardButton = get('open-whiteboard');
  const readonly = get('board-readonly');
  const choiceLabel = get('choice-label');
  const correctLabel = get('correct-label');
  const kind = get<HTMLSelectElement>('activity-kind');
  const list = get('activity-list');
  const lifetime = new AbortController();
  const events = { signal: lifetime.signal };
  const tasks = new Map<string, Task>();
  const busyTasks = new Set<string>();
  const results = new Map<string, { counts: number[] }>();
  let page = 0;
  let generation = 0;
  let canDraw = host;
  let strokes: SharedStroke[] = [];
  let pending: (Stroke & { id: string }) | undefined;
  let pointer: number | undefined;

  function drawStroke(stroke: SharedStroke) {
    const [first, ...rest] = stroke.points ?? [];
    if (!context || !first) return;
    context.save();
    context.beginPath();
    context.lineWidth = stroke.width;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.strokeStyle = stroke.color === '#f8fafc' ? '#23362c' : stroke.color;
    context.globalAlpha = stroke.tool === 'highlighter' ? 0.35 : 1;
    if (stroke.tool === 'eraser') context.globalCompositeOperation = 'destination-out';
    context.moveTo(first.x, first.y);
    if (!rest.length) context.lineTo(first.x + 0.01, first.y);
    for (const point of rest) context.lineTo(point.x, point.y);
    context.stroke();
    context.restore();
  }

  function draw() {
    context?.clearRect(0, 0, canvas.width, canvas.height);
    for (const stroke of strokes) drawStroke(stroke);
    if (pending) drawStroke(pending);
  }

  function redrawPermissions() {
    readonly.hidden = canDraw;
    for (const id of ['board-tool', 'board-color', 'board-width']) {
      get<HTMLInputElement>(id).disabled = !canDraw;
    }
    canvas.dataset['canDraw'] = String(canDraw);
  }

  async function openPage(index: number, announce: boolean) {
    if (index < 0 || index > 50) return;
    board.hidden = false;
    boardButton.setAttribute('aria-expanded', 'true');
    page = index;
    strokes = [];
    pending = undefined;
    pointer = undefined;
    const request = ++generation;
    get('board-page').textContent = 'Page ' + (page + 1);
    get<HTMLButtonElement>('board-prev').disabled = page === 0;
    get<HTMLButtonElement>('board-next').disabled = page === 50;
    draw();
    if (announce && host) socket.whiteboardPage(index);
    try {
      const initial = (await api.whiteboard(classId, token)).find(item => item.page_index === index)?.strokes ?? [];
      if (page !== index || generation !== request) return;
      const ids = new Set(initial.map(stroke => (stroke as SharedStroke).id).filter(Boolean));
      strokes = [...initial, ...strokes.filter(stroke => stroke.id && !ids.has(stroke.id))];
      draw();
    } catch (failure) {
      error(failure instanceof Error ? failure.message : 'Could not load the whiteboard.');
    }
  }

  function point(event: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(canvas.width, ((event.clientX - rect.left) / rect.width) * canvas.width)),
      y: Math.max(0, Math.min(canvas.height, ((event.clientY - rect.top) / rect.height) * canvas.height)),
    };
  }

  canvas.addEventListener('pointerdown', event => {
    if (!canDraw || pointer !== undefined || event.button !== 0) return;
    const tool = get<HTMLSelectElement>('board-tool').value as Stroke['tool'];
    pointer = event.pointerId;
    canvas.setPointerCapture(pointer);
    pending = {
      id: crypto.randomUUID(), tool, color: get<HTMLInputElement>('board-color').value,
      width: Number(get<HTMLInputElement>('board-width').value) * (tool === 'eraser' ? 6 : 1),
      points: [point(event)],
    };
    draw();
  }, events);

  canvas.addEventListener('pointermove', event => {
    if (event.pointerId !== pointer || !pending || pending.points.length >= 5000) return;
    pending.points.push(point(event));
    draw();
  }, events);

  async function finish(event: PointerEvent) {
    if (event.pointerId !== pointer || !pending) return;
    const committed = pending;
    const targetPage = page;
    const targetGeneration = generation;
    pending = undefined;
    pointer = undefined;
    strokes.push(committed);
    draw();
    try {
      await api.appendWhiteboardStroke(classId, token, targetPage, committed);
    } catch (failure) {
      if (generation === targetGeneration) {
        strokes = strokes.filter(item => item.id !== committed.id);
        draw();
      }
      error(failure instanceof Error ? failure.message : 'Could not save the stroke.');
    }
  }

  canvas.addEventListener('pointerup', event => void finish(event), events);
  canvas.addEventListener('pointercancel', event => void finish(event), events);
  boardButton.addEventListener('click', () => {
    if (board.hidden) void openPage(page, true);
    else get('board-close').click();
  }, events);
  get('board-close').addEventListener('click', () => {
    board.hidden = true;
    boardButton.setAttribute('aria-expanded', 'false');
  }, events);
  get('board-prev').addEventListener('click', () => void openPage(page - 1, true), events);
  get('board-next').addEventListener('click', () => void openPage(page + 1, true), events);

  function action(text: string, run: () => Promise<void>) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.addEventListener('click', () => {
      button.disabled = true;
      void run().catch(failure => error(failure instanceof Error ? failure.message : 'Could not complete the activity.'))
        .finally(() => { button.disabled = false; });
    });
    return button;
  }

  async function answer(task: Task, body: { answer_index?: number; text?: string }) {
    if (busyTasks.has(task.id)) return;
    busyTasks.add(task.id);
    try {
      await api.respond(classId, task.id, token, body);
      tasks.set(task.id, { ...tasks.get(task.id) ?? task, answered: true });
      renderActivities();
    } finally { busyTasks.delete(task.id); }
  }

  function renderActivities() {
    if (!tasks.size) {
      const empty = document.createElement('p');
      empty.textContent = 'No activities yet.';
      list.replaceChildren(empty);
      return;
    }
    list.replaceChildren(...[...tasks.values()].map(task => {
      const card = document.createElement('article');
      card.className = 'activity';
      const title = document.createElement('h3');
      title.textContent = task.title;
      card.append(title);
      if (task.kind === 'file' && task.is_open && !task.answered) {
        const response = document.createElement('textarea');
        response.maxLength = 4000;
        response.setAttribute('aria-label', 'Assignment response');
        card.append(response, action('Submit response', async () => {
          const text = response.value.trim();
          if (text) await answer(task, { text });
        }));
      } else {
        task.options.forEach((option, index) => {
          const count = results.get(task.id)?.counts[index];
          const button = action(option, () => answer(task, { answer_index: index }));
          button.disabled = task.answered === true || !task.is_open;
          if (count !== undefined) button.textContent += ` · ${count}`;
          card.append(button);
        });
      }
      const state = document.createElement('p');
      state.textContent = task.answered ? 'Answer submitted' : task.is_open ? '' : 'Closed by host';
      card.append(state);
      if (host) {
        card.append(action('Results', async () => {
          results.set(task.id, await api.results(classId, task.id));
          renderActivities();
        }));
        if (task.is_open) card.append(action('Close activity', async () => {
          const closed = await api.closeTask(classId, task.id);
          tasks.set(task.id, { ...closed, answered: Boolean(task.answered) });
          renderActivities();
        }));
      }
      return card;
    }));
  }

  async function loadActivities() {
    for (const task of await api.tasks(classId, token)) {
      tasks.set(task.id, { ...task, answered: Boolean(task.answered || tasks.get(task.id)?.answered) });
    }
    renderActivities();
  }

  kind.addEventListener('change', () => {
    choiceLabel.hidden = kind.value === 'file';
    correctLabel.hidden = kind.value !== 'quiz';
  }, events);
  get<HTMLFormElement>('create-activity').addEventListener('submit', event => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const button = form.querySelector('button');
    if (!button || button.disabled) return;
    button.disabled = true;
    const quiz = kind.value === 'quiz';
    const title = get<HTMLInputElement>('activity-title').value.trim();
    const options = kind.value === 'file' ? [] : get<HTMLTextAreaElement>('activity-choices').value.split('\n').map(item => item.trim()).filter(Boolean);
    void api.createTask(classId, {
      kind: kind.value, title, options,
      ...(quiz ? { correct_index: Number(get<HTMLInputElement>('correct-choice').value) - 1 } : {}),
    }).then(task => {
      tasks.set(task.id, task);
      form.reset();
      kind.dispatchEvent(new Event('change'));
      renderActivities();
    }).catch(failure => error(failure instanceof Error ? failure.message : 'Could not post the activity.'))
      .finally(() => { button.disabled = false; });
  }, events);

  boardButton.hidden = false;
  get('class-activities').hidden = false;
  get('create-activity').hidden = !host;
  redrawPermissions();
  void loadActivities().catch(failure => error(failure instanceof Error ? failure.message : 'Could not load the activities.'));

  return {
    event(event: RealtimeEvent) {
      if (event.type === 'hello' || event.type === 'permission') {
        canDraw = host || event.can_draw;
        redrawPermissions();
      } else if (event.type === 'wb_page' && !host) {
        void openPage(event.page_index, false);
      } else if (event.type === 'wb_stroke' && event.page_index === page && !board.hidden) {
        const stroke = event.stroke as SharedStroke | undefined;
        if (stroke?.points?.length && (!stroke.id || !strokes.some(item => item.id === stroke.id))) {
          strokes.push(stroke);
          draw();
        }
      } else if (event.type === 'task') {
        const task = event.task as Task;
        tasks.set(task.id, { ...task, ...(tasks.get(task.id) ?? {}) });
        renderActivities();
      } else if (event.type === 'task_closed') {
        const task = tasks.get(event.task_id);
        if (task) tasks.set(task.id, { ...task, is_open: false });
        renderActivities();
      } else if (event.type === 'task_results' && results.has(event.task_id)) {
        results.set(event.task_id, { counts: event.counts });
        renderActivities();
      }
    },
    dispose() { lifetime.abort(); },
  };
}
