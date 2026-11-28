import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mapNytRecipe, parseIngredientLine, plainText, mapNutrition, pickImage, nytIdFromUrl } from '../src/nyt/mapper.js';
import { parseUserId } from '../src/nyt/client.js';

// Shaped like /api/v2/recipes/{id} (fields checked 2026-11-28); text is made up.
const payload = {
  id: 1001,
  name: 'Test Skillet Rice &amp; Peas',
  url: 'https://cooking.nytimes.com/recipes/1001-test-skillet-rice',
  byline: 'A COOK',
  content_attribution: { primary_byline: { names: ['A Cook'] } },
  yield: '4 servings',
  cooking_time: { display: '40 minutes, plus resting', minutes: '40.0' },
  prep_time: { display: '', minutes: null },
  cook_time: { display: '40 minutes', minutes: 40 },
  topnote: { content: '<p>A short <em>intro</em>.</p>' },
  image: { crops: [{ name: 'card', width: 252, url: 'https://img/card.jpg' }, { name: 'rotd', width: 1500, url: 'https://img/rotd.jpg' }] },
  parts: [
    { name: 'FOR THE RICE:', ingredients: [
      { display_quantity: '1', display_text: '½ cups medium-grain rice (about 10 ounces)' },
      { display_quantity: '', display_text: '½ cup finely chopped onion' },
      { display_quantity: '5', display_text: 'garlic cloves, thinly sliced' },
      { display_quantity: '', display_text: 'Kosher salt and black pepper' },
    ] },
    { name: '', ingredients: [
      { display_quantity: '2', display_text: 'pounds boneless, skinless chicken thighs' },
      { display_quantity: '', display_text: '½ cup plus 1 tablespoon olive oil' },
      { display_quantity: '', display_text: '¼ pound/4 ounces chorizo, sliced' },
    ] },
  ],
  part_metrics: [
    { name: '', ingredients: [
      { display_text: '285 grams medium-grain rice' },
      { display_text: '75 grams finely chopped onion' },
      { display_text: '5 garlic cloves, thinly sliced' },
      { display_text: 'Kosher salt and black pepper' },
    ] },
    { name: '', ingredients: [
      { display_text: '905 grams boneless, skinless chicken thighs' },
      { display_text: '120 milliliters olive oil' },
      { display_text: '115 grams chorizo, sliced' },
    ] },
  ],
  directions: [
    { name: '', steps: [{ description: 'Heat oven to 450 degrees. Cook about <span class="timer" data-seconds="180">3 minutes</span>.' }] },
    { name: 'To serve', steps: [{ description: 'Serve.' }] },
  ],
  nutritional_information: [{ header: 'Nutritional analysis per serving (4 servings)', description: '611 calories; 21 grams fat; 1298 milligrams sodium' }],
  notes: [],
};

describe('NYT mapper', () => {
  it('maps a recipe into AnyList fields', () => {
    const r = mapNytRecipe(payload);
    assert.equal(r.nytId, '1001');
    assert.equal(r.name, 'Test Skillet Rice & Peas');
    assert.equal(r.sourceName, 'NYT Cooking');
    assert.equal(r.sourceUrl, payload.url);
    assert.equal(r.cookMinutes, 40);
    assert.equal(r.prepMinutes, null);
    assert.equal(r.servings, '4 servings');
    assert.equal(r.photoUrl, 'https://img/rotd.jpg');
    assert.match(r.note, /^By A Cook\n\nTotal time: 40 minutes, plus resting\n\nA short intro\./);
  });

  it('turns ingredient groups into headings and splits quantity, item, and note', () => {
    const [heading, rice, onion, garlic, salt, chicken, oil, chorizo] = mapNytRecipe(payload).ingredients;
    assert.deepEqual(heading, { name: 'For the rice', heading: true });
    assert.deepEqual(rice, { name: 'medium-grain rice', quantity: '1 1/2 cups', note: '285 g; about 10 ounces' });
    assert.deepEqual(onion, { name: 'finely chopped onion', quantity: '1/2 cup', note: '75 g' });
    assert.deepEqual(garlic, { name: 'garlic cloves', quantity: '5', note: 'thinly sliced' });
    assert.deepEqual(salt, { name: 'Kosher salt and black pepper', quantity: undefined, note: undefined });
    assert.deepEqual(chicken, { name: 'boneless skinless chicken thighs', quantity: '2 pounds', note: '905 g' });
    assert.deepEqual(oil, { name: 'olive oil', quantity: '1/2 cup plus 1 tablespoon', note: '120 ml' });
    assert.deepEqual(chorizo, { name: 'chorizo', quantity: '1/4 pound/4 ounces', note: '115 g; sliced' });
  });

  it('keeps step text plain and makes step groups into "# " headings', () => {
    assert.deepEqual(mapNytRecipe(payload).steps, ['Heat oven to 450 degrees. Cook about 3 minutes.', '# To serve', 'Serve.']);
  });

  it('formats nutrition one item per line', () => {
    assert.equal(mapNutrition(payload.nutritional_information),
      'Nutritional analysis per serving (4 servings)\nCalories: 611\nFat: 21 g\nSodium: 1298 mg');
    assert.equal(mapNutrition([]), null);
  });

  it("adds NYT's tips to the recipe note", () => {
    const one = mapNytRecipe({ ...payload, notes: [{ description: 'Use Greek yogurt thinned with water.' }] });
    assert.equal(one.tipCount, 1);
    assert.match(one.note, /Tip:\n- Use Greek yogurt thinned with water\.$/);
    assert.match(mapNytRecipe({ ...payload, notes: [{ description: 'A.' }, { description: 'B.' }] }).note, /Tips:\n- A\.\n- B\.$/);
  });

  it('puts grams in the quantity and the volume in the note when NYT gives both', () => {
    const r = mapNytRecipe({ ...payload,
      parts: [{ name: '', ingredients: [{ display_quantity: '', display_text: '1 cup/227 grams mascarpone' }] }],
      part_metrics: [{ name: '', ingredients: [{ display_text: '227 grams mascarpone' }] }] });
    assert.deepEqual(r.ingredients[0], { name: 'mascarpone', quantity: '227 g', note: '1 cup' });
  });

  it('reads a bare pinch or dash as the quantity', () => {
    assert.deepEqual(parseIngredientLine('Pinch ground nutmeg'), { quantity: 'pinch', name: 'ground nutmeg', note: '' });
    assert.deepEqual(parseIngredientLine('A dash of hot sauce, optional'), { quantity: 'dash', name: 'hot sauce', note: 'optional' });
  });

  it('parses sizes and ranges', () => {
    assert.deepEqual(parseIngredientLine('1 (15-ounce) can chickpeas, drained'), { quantity: '1 (15-ounce) can', name: 'chickpeas', note: 'drained' });
    assert.deepEqual(parseIngredientLine('1 to 2 ounces bittersweet chocolate, for shaving (optional)'), { quantity: '1 to 2 ounces', name: 'bittersweet chocolate', note: 'for shaving (optional)' });
  });

  it('handles helpers', () => {
    assert.equal(plainText('a&#39;b &nbsp; c'), "a'b c");
    assert.equal(pickImage({ crops: [{ name: 'x', width: 10, url: 'u1' }, { name: 'y', width: 20, url: 'u2' }] }), 'u2');
    assert.equal(nytIdFromUrl('https://cooking.nytimes.com/recipes/1020044-vegetable-paella?x=1'), '1020044');
    assert.equal(nytIdFromUrl('https://example.com/recipes/1'), null);
    assert.equal(parseUserId('regi_id=123456789|abc'), '123456789');
    assert.equal(parseUserId('https://cooking.nytimes.com/api/v2/users/987/search/recipe_box_search'), '987');
    assert.equal(parseUserId(' 42 '), '42');
    assert.equal(parseUserId('nope'), null);
  });
});
