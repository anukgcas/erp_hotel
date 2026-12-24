(function(){
var nav=document.querySelector('nav[aria-label="Main menu"]');if(!nav)return;
var groups=[].slice.call(nav.children);
function set(g,open){var b=g.querySelector("button"),ul=g.querySelector("ul");if(!b||!ul)return;ul.style.display=open?"":"none";b.setAttribute("aria-expanded",open);var s=b.querySelectorAll("svg");var c=s[s.length-1];if(c)c.classList.toggle("rotate-90",open)}
groups.forEach(function(g,i){var has=!!g.querySelector('[aria-current="page"]');set(g,has||i===0);
var b=g.querySelector("button");if(b)b.addEventListener("click",function(){set(g,b.getAttribute("aria-expanded")!=="true")})});
})();
