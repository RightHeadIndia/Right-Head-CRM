(() => {
  if (!window.matchMedia('(pointer: fine)').matches) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const ring = document.createElement('div');
  ring.className = 'smooth-pointer-ring';
  document.body.appendChild(ring);

  let targetX = -100;
  let targetY = -100;
  let currentX = -100;
  let currentY = -100;
  let visible = false;
  let frame = 0;

  const animate = () => {
    currentX += (targetX - currentX) * 0.24;
    currentY += (targetY - currentY) * 0.24;
    ring.style.setProperty('--smooth-x', `${currentX - ring.offsetWidth / 2}px`);
    ring.style.setProperty('--smooth-y', `${currentY - ring.offsetHeight / 2}px`);
    ring.style.transform = `translate3d(${currentX - ring.offsetWidth / 2}px, ${currentY - ring.offsetHeight / 2}px, 0)`;
    frame = requestAnimationFrame(animate);
  };

  document.addEventListener('pointermove', event => {
    targetX = event.clientX;
    targetY = event.clientY;
    if (!visible) {
      visible = true;
      ring.style.opacity = '1';
      frame = requestAnimationFrame(animate);
    }
  }, { passive: true });

  document.addEventListener('pointerleave', () => {
    visible = false;
    ring.style.opacity = '0';
    cancelAnimationFrame(frame);
  });

  document.addEventListener('pointerover', event => {
    ring.classList.toggle('is-hovering', Boolean(event.target.closest('button, a, input, select, textarea, [role="button"]')));
  }, { passive: true });

  document.addEventListener('pointerdown', () => ring.classList.add('is-clicking'), { passive: true });
  document.addEventListener('pointerup', () => ring.classList.remove('is-clicking'), { passive: true });
})();
