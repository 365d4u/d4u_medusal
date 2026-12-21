'use strict'
// Run from any working directory. No services or installed packages required.
for(const name of ['feed','actions','contact','privacy','deposit','express42','interaction43','context44','reviews44']){
  console.log('\nV44 / '+name)
  require('./'+name+'.cjs')
}
console.log('\nAll V44 offline checks passed.')
