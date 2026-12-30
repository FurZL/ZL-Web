<template>
  <svg width="82" viewBox="0 0 100 82" fill="none" stroke="var(--ink)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <g class="book">
      <g transform="rotate(-9 46 43)">
        <rect x="17" y="16" width="56" height="57" rx="8" fill="var(--shadow)" stroke="none" />
        <rect x="14" y="12" width="56" height="57" rx="8" fill="var(--card)" />
        <path d="M14 28V20Q14 12 22 12H62Q70 12 70 20V28Z" fill="var(--mint)" />
        <path d="M26 8v10M42 8v10M58 8v10" stroke-width="4" />
        <path d="M23 38h6m8 0h6m-20 9h6m8 0h6m-20 9h6" stroke="var(--sky)" stroke-width="3" />
        <path d="M53 36h9v10l-4.5-3-4.5 3Z" fill="var(--orange)" stroke-width="1.5" />
      </g>
      <g transform="rotate(12 71 56)">
        <circle cx="71" cy="56" r="17" fill="var(--honey)" />
        <path d="m63.5 56 5 5 10-11" stroke-width="3.6" />
      </g>
    </g>
    <path class="glint" d="M84 9q0 9 8 9-8 0-8 9 0-9-8-9 8 0 8-9Z" fill="var(--honey)" stroke-width="1.6" />
    <path d="M6 54l4 1M7 64l4-4" />
  </svg>
</template>

<style scoped>
@media (prefers-reduced-motion: no-preference) {
  .book { transform-origin: center; animation: stick .55s var(--ease-out); }
  .glint { transform-box: fill-box; transform-origin: center; animation: flick .42s .25s both var(--ease-pop); }
  svg:hover .book { transform: rotate(4deg); transition: transform .25s var(--ease-out); }
  @keyframes stick { from { opacity: 0; transform: translateY(12px) rotate(-9deg); } }
  @keyframes flick { from { transform: scale(.2); opacity: 0; } }
}
</style>
