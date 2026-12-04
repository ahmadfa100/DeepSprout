document.documentElement.classList.add('js');

const reveals = document.querySelectorAll('.reveal');
if ('IntersectionObserver' in window) {
  const observer = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        entry.target.classList.add('visible');
        observer.unobserve(entry.target);
      }
    });
  }, { threshold: .08, rootMargin: '0px 0px -25px 0px' });
  reveals.forEach(item => observer.observe(item));
} else {
  reveals.forEach(item => item.classList.add('visible'));
}

const comparison = document.getElementById('compare');
const differencesButton = document.getElementById('differences-toggle');
differencesButton.addEventListener('click', () => {
  const showDifferences = differencesButton.getAttribute('aria-pressed') !== 'true';
  differencesButton.setAttribute('aria-pressed', String(showDifferences));
  differencesButton.textContent = showDifferences ? 'Show all features' : 'Show differences only';
  comparison.classList.toggle('differences-only', showDifferences);
});

// Checkout: one submission at a time. The server also refuses a second live subscription.
const checkoutButtons = [...document.querySelectorAll('[data-checkout]')];
const resetCheckout = () => checkoutButtons.forEach(button => {
  button.disabled = false;
  button.removeAttribute('aria-busy');
  if (button.dataset.label) button.firstChild.textContent = button.dataset.label;
});
document.querySelectorAll('.checkout-form').forEach(form => {
  form.addEventListener('submit', event => {
    if (form.dataset.sent === 'true') { event.preventDefault(); return; }
    form.dataset.sent = 'true';
    checkoutButtons.forEach(button => {
      button.dataset.label = button.firstChild.textContent;
      button.disabled = true;
    });
    const button = form.querySelector('[data-checkout]');
    button.setAttribute('aria-busy', 'true');
    button.firstChild.textContent = 'Opening secure checkout… ';
  });
});
// Returning with the browser's Back button from Stripe restores a cached page: make the buttons usable again.
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  document.querySelectorAll('.checkout-form').forEach(form => { delete form.dataset.sent; });
  resetCheckout();
});

// After sign-in the page returns with ?plan=monthly|annual: bring that plan into view.
const selected = document.querySelector('.plan-card.is-selected');
if (selected) {
  selected.classList.add('visible');
  selected.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  selected.querySelector('[data-checkout], a.plan-button')?.focus({ preventScroll: true });
}
