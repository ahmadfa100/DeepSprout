const contents = document.querySelector('.legal-contents');
const mobile = matchMedia('(max-width: 740px)');

const setContents = () => { contents.open = !mobile.matches; };
setContents();
mobile.addEventListener('change', setContents);

contents.addEventListener('click', event => {
  if (mobile.matches && event.target.closest('a')) contents.open = false;
});
