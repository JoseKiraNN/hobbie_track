const grid = document.querySelector('.map-grid');
const readout = document.querySelector('#map-readout');
const links = [...grid.querySelectorAll('a.map-pixel')];

grid.addEventListener('pointerover', (event) => {
  const tile = event.target.closest('.map-pixel');
  if (tile) readout.textContent = tile.title;
});

if (links.length) {
  const arrows = new Map([
    ['ArrowUp', [-1, 0]], ['ArrowDown', [1, 0]],
    ['ArrowLeft', [0, -1]], ['ArrowRight', [0, 1]],
  ]);
  const rows = grid.tBodies[0].rows;
  let active = links.find((link) => link.getAttribute('aria-current') === 'date') ?? links[0];
  for (const link of links) link.tabIndex = link === active ? 0 : -1;
  readout.textContent += ' Con el teclado, usa las flechas para recorrer los píxeles activos.';

  grid.addEventListener('focusin', (event) => {
    const link = event.target.closest('a.map-pixel');
    if (!link) return;
    active.tabIndex = -1;
    active = link;
    active.tabIndex = 0;
    readout.textContent = link.title;
  });

  grid.addEventListener('keydown', (event) => {
    const direction = arrows.get(event.key);
    const cell = event.target.closest('a.map-pixel')?.closest('td');
    if (!direction || !cell || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    const [dy, dx] = direction;
    let row = cell.parentElement.sectionRowIndex + dy;
    let column = cell.cellIndex + dx;
    while (rows[row]?.cells[column]) {
      const link = rows[row].cells[column].querySelector('a.map-pixel');
      if (link) {
        link.focus();
        break;
      }
      row += dy;
      column += dx;
    }
  });
}
