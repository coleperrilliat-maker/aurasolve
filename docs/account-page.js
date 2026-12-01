import {colleges,reviews} from './account-content.js';
const bar=document.querySelector('.topbar');
if(bar && !matchMedia('(prefers-reduced-motion: reduce)').matches){
  const onScroll=()=>bar.classList.toggle('is-scrolled', window.scrollY>12);
  onScroll();
  window.addEventListener('scroll', onScroll, {passive:true});
}
const $=id=>document.getElementById(id);
function node(tag,className,text) {
  const element=document.createElement(tag);
  if(className)element.className=className;
  if(text!==undefined)element.textContent=text;
  return element;
}
if(colleges.length) {
  const group=node('ul','campus-group');group.setAttribute('aria-label','College inspiration');
  for(const college of colleges) {
    const item=node('li','logo-mark'),image=node('img');
    image.src=college.image;image.alt=college.name;image.loading='lazy';image.decoding='async';
    item.append(image);group.append(item);
  }
  const copy=group.cloneNode(true);copy.setAttribute('aria-hidden','true');copy.dataset.copy='';
  $('campus-track').replaceChildren(group,copy);$('campus-section').hidden=false;
  let paused=false;
  $('campus-motion').onclick=()=>{
    paused=!paused;$('campus-section').dataset.paused=String(paused);
    $('campus-motion').setAttribute('aria-pressed',String(paused));
    $('campus-motion').setAttribute('aria-label',`${paused?'Resume':'Pause'} college carousel`);
    $('campus-motion-label').textContent=paused?'Resume':'Pause';
  };
}
if(reviews.length) {
  const examples=reviews.some(review=>review.example);
  $('stories-sample-label').hidden=!examples;
  $('stories-intro').textContent=examples?'Illustrative student stories and grade changes. These are examples, not verified results.':'Students sharing their experience. Individual results vary.';
  for(const review of reviews) {
    const card=node('li','review'),head=node('div','review-head'),name=node('div','review-who');
    name.append(node('strong','',review.name),node('span','',review.subject));
    head.append(node('span','review-avatar',review.initials),name);card.append(head);
    const rating=Math.max(0,Math.min(5,Number(review.rating)||0));
    const stars=node('span','story-stars','★'.repeat(rating));stars.setAttribute('aria-label',`${review.example?'Example rating: ':''}${rating} out of 5 stars`);
    card.append(stars,node('p','review-quote',`“${review.quote}”`));
    if(review.before && review.after) {
      const grade=node('div','story-grade');grade.setAttribute('aria-label',`${review.example?'Example grade change: ':''}${review.before} to ${review.after}`);
      grade.append(node('strong','grade-before',review.before),node('span','grade-arrow','→'),node('strong','grade-after',review.after));card.append(grade);
    }
    card.append(node('p','story-example',review.example?'Sample review · Illustrative grade change':'Student-reported results'));
    $('student-story-grid').append(card);
  }
  $('student-stories').hidden=false;
}
