const review = document.getElementById('invitation-review');
const token = new URLSearchParams(location.hash.slice(1)).get('token');
const validToken = review?.dataset.tokenMax
  ? token?.length <= Number(review.dataset.tokenMax) && /^[A-Za-z0-9_-]+$/.test(token)
  : /^[A-Za-z0-9_-]{43}$/.test(token || '');
if (review && validToken) {
  history.replaceState(null, '', location.pathname);
  document.getElementById('invitation-status').textContent = 'Opening your invitation…';
  review.elements.Token.value = token;
  review.submit();
}

document.querySelectorAll('.password-toggle').forEach(button => {
  button.addEventListener('click', () => {
    const input = document.getElementById(button.getAttribute('aria-controls'));
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    button.setAttribute('aria-pressed', String(show));
    button.textContent = show ? 'Hide' : 'Show';
  });
});
