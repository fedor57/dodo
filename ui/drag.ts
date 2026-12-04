// Drag and drop (project view).
import { S, splitKey } from './core.ts';
import { updateTask } from './actions.ts';

// Dragging moves a task to another section (or out of its parent). There is no manual order:
// lists sort by priority, closeness of the date, and name.
export function enableDrag(container: HTMLElement): void {
  let dragKey: string | null = null;
  container.addEventListener('dragstart', e => {
    const li = (e.target as Element).closest<HTMLElement>('.task[draggable]');
    if (!li) return;
    dragKey = li.dataset.key!; // task rows carry their key
    li.classList.add('dragging');
    if (e.dataTransfer) { // always set on drag events
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', dragKey);
    }
  });
  container.addEventListener('dragend', () => { dragKey = null; container.querySelectorAll('.dragging,.drop-target').forEach(x => x.classList.remove('dragging', 'drop-target')); });
  container.addEventListener('dragover', e => {
    if (!dragKey) return;
    const ul = (e.target as Element).closest<HTMLElement>('ul.tasks[data-project]');
    if (!ul) return;
    e.preventDefault();
    container.querySelectorAll('.drop-target').forEach(x => x !== ul && x.classList.remove('drop-target'));
    ul.classList.add('drop-target');
  });
  container.addEventListener('drop', e => {
    const ul = (e.target as Element).closest<HTMLElement>('ul.tasks[data-project]');
    if (!dragKey || !ul) return;
    e.preventDefault();
    const [space, id] = splitKey(dragKey);
    if (space !== ul.dataset.space) return;
    const t = S.tasks.find(x => x.space === space && x.id === id);
    const sectionId = ul.dataset.list || null;
    if (t && ((t.sectionId || null) !== sectionId || t.parentId)) updateTask(t, { sectionId, parentId: null });
  });
}
