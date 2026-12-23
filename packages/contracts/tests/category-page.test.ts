import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CategoryPageConfigV1, categoryPageJsonSchema, defaultCategoryPage, CARD_STYLE_PRESETS,
  CategoryEntityPatchSchema, ProductCardStylePatchSchema } from '../src/category-page'

test('category discovery exports a strict v1 input schema with the required main section',()=>{
  const schema = categoryPageJsonSchema()
  assert.equal(schema.additionalProperties,false)
  assert.deepEqual(schema.required,['schema_version','sections'])
  assert.equal(schema.properties.sections.minContains,1)
  assert.equal(schema.properties.sections.maxContains,1)
  assert.deepEqual(Object.keys(CARD_STYLE_PRESETS),['atelier_default','gallery_minimal','editorial_bordered','compact_catalog'])
  assert.deepEqual(ProductCardStylePatchSchema.parse({radius:'sm'}),{radius:'sm'})
  const config = defaultCategoryPage()
  assert.deepEqual(config.filters.dimensions.map(d=>d.key),['feeds','subcategories','tags','collections'])
  const sections = [{...config.sections[0],layout_mode:'grid'}]
  for (const [preset,style] of Object.entries(CARD_STYLE_PRESETS)) {
    assert.equal(CategoryPageConfigV1.safeParse({...config,sections,card_style:{preset}}).success,style.aspect_ratio!=='natural')
    assert.equal(CategoryPageConfigV1.safeParse({...config,sections,card_style:{preset,aspect_ratio:'natural'}}).success,false)
    assert.equal(CategoryPageConfigV1.safeParse({...config,sections,card_style:{preset,aspect_ratio:'4:5'}}).success,true)
  }
})

test('hero, pills and featured rail remain ordered and reject unknown nested fields',()=>{
  const catalog = defaultCategoryPage().sections[0]
  const hero = {id:'hero',type:'hero_banner',slides:[{id:'first',alt:'Gold',desktop_image_url:'https://img.3654u.top/c365/hero.webp'}]}
  const pills = {id:'pills',type:'sub_category_pills'}
  const rail = {id:'rail',type:'featured_carousel',source:{kind:'sort_top'}}
  const page = {schema_version:1,sections:[hero,pills,rail,catalog]}
  assert.deepEqual(CategoryPageConfigV1.parse(page).sections.map(s=>s.id),['hero','pills','rail','catalog'])
  for (const invalid of [
    {...rail,source:{...rail.source,query:'anything'}}, {...pills,id:'catalog'}, {...hero,style:'display:none'},
    {...rail,card_style_override:{visibility:{html:true}}}, {...rail,source:{kind:'manual_handles',handles:['a','a']}},
    {...rail,id:'constructor'}, {...rail,id:'__proto__'}, {...rail,id:'prototype'}, {...rail,id:'toString'},
    {...hero,id:'constructor'}, {...pills,id:'__proto__'},
  ]) assert(!CategoryPageConfigV1.safeParse({...page,sections:[invalid,catalog]}).success)
  for (const value of [{handle:'renamed'},{name:'<script>'},{description:'javascript:alert(1)'},{is_active:1}])
    assert(!CategoryEntityPatchSchema.safeParse(value).success)
})
