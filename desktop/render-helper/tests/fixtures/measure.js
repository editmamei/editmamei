(() => {
  const boxes = {};
  for (const el of document.querySelectorAll('[id]')) {
    const r = el.getBoundingClientRect();
    boxes[el.id] = { x: r.x, y: r.y, w: r.width, h: r.height };
  }
  return { boxes, size: [window.innerWidth, window.innerHeight] };
})()
