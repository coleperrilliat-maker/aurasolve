import {colleges,reviews} from './account-content.js';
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
    const item=node('li'),image=node('img');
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
    $('campus-motion-label').textContent=paused?'Resume':'Pause';$('campus-motion-icon').textContent=paused?'▷':'Ⅱ';
  };
}
if(reviews.length) {
  const examples=reviews.some(review=>review.example);
  $('stories-sample-label').hidden=!examples;
  $('stories-intro').textContent=examples?'Illustrative student stories and grade changes. These are examples, not verified results.':'Students sharing their experience. Individual results vary.';
  for(const review of reviews) {
    const card=node('article','student-story'),top=node('div','story-topline');
    const rating=Math.max(0,Math.min(5,Number(review.rating)||0));
    const stars=node('span','story-stars','★'.repeat(rating));stars.setAttribute('aria-label',`${review.example?'Example rating: ':''}${rating} out of 5 stars`);
    top.append(stars);if(review.example)top.append(node('span','story-example','Sample review'));
    card.append(top);
    if(review.before && review.after) {
      const grade=node('div','story-grade');grade.setAttribute('aria-label',`${review.example?'Example grade change: ':''}${review.before} to ${review.after}`);
      grade.append(node('strong','grade-before',review.before),node('span','grade-arrow','→'),node('strong','grade-after',review.after));card.append(grade);
    }
    card.append(node('p','story-subject',`${review.subject} · ${review.example?'Illustrative improvement':'Student-reported improvement'}`),node('blockquote','',`“${review.quote}”`));
    const person=node('div','story-person'),name=node('div');
    name.append(node('strong','',review.name),node('p','',review.example?'Sample student story':review.subject));
    person.append(node('span','story-avatar',review.initials),name);card.append(person);$('student-story-grid').append(card);
  }
  $('student-stories').hidden=false;
}
