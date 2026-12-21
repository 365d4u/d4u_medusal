'use strict'
// Run from any working directory. No services or installed packages required.
for(const name of ['feed','actions','contact','privacy','deposit']){
  console.log('\nV40 / '+name)
  require('./'+name+'.cjs')
}
console.log('\nAll V40 offline checks passed.')
