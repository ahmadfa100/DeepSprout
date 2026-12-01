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
  differencesButton.textContent = showDifferences ? 'Show all features' : 'Show proposal details';
  comparison.classList.toggle('differences-only', showDifferences);
});

const planDialog = document.getElementById('plan-dialog');
const dialogTitle = document.getElementById('dialog-title');
document.querySelectorAll('[data-plan]').forEach(button=>{
  button.addEventListener('click',()=>{
    dialogTitle.textContent = button.closest('.plan-card').querySelector('h2').textContent;
    planDialog.showModal();
  });
});
planDialog.addEventListener('click', event => { if (event.target === planDialog) planDialog.close(); });
