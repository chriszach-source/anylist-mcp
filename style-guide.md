# AnyList style guide

How recipes are written in this AnyList. Follow it whenever you create, import, or edit recipes and their ingredients.

## Before saving

- After a recipe has been refined in chat, ask the user whether they want it added to AnyList. Don't add it unasked.
- To change a recipe that already exists, use `update`, not `create`.

## Recipe titles

- Title Case. Keep these words lowercase unless they come first: a, an, the, and, or, with, of, in, on.

## Ingredients

- Use the separate fields: the amount with its unit in Quantity, the ingredient in Name, and prep details, alternates, volume equivalents, and "optional" in Note. For example: Quantity "3.5 g", Name "kosher salt", Note "about 1 1/4 tsp Diamond Crystal or 3/4 tsp Morton, plus more to taste".
- Group the ingredients for each sub-part under a heading, such as "Sauce". A heading has no quantity.
- Gram weights matter most for baking and for ingredients that are messy to measure by volume. In those cases, put the grams in Quantity and the usual volume in Note.
- Salt, pepper, and "to taste" items may have no quantity.

## Steps

- One step per entry. Don't number steps by hand; AnyList numbers them.
- A step that is only `# Sauce` is an unnumbered section heading. `**bold**` and `_italic_` render.
- For anything cooked to doneness, give the target internal temperature.

## Notes and nutrition

- Every recipe has notes.
- Nutrition facts go in the Nutrition field, one item per line, never in the notes.
- Label anything you added, such as estimates, conversions, or tips, as yours in the notes.

## Sources and photos

- One primary source: its name in Source and its URL in Source URL.
- A recipe customized from several sources: name every source and include each URL in the notes.
- Every recipe gets a representative photo: the source page's main image when there is one, otherwise a fitting image of the finished dish from the web.

## Audit rules

Used by `recipes` → `audit`. Keep this block valid JSON.

```json
{
  "titleLowercaseWords": ["a", "an", "the", "and", "or", "with", "of", "in", "on"],
  "prepInNote": true,
  "requireGrams": false,
  "noQuantityOk": ["salt", "pepper", "to taste"],
  "requireNutrition": false
}
```
