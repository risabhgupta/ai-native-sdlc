Product pages sometimes get broken addresses

Our `slugify` function turns titles into URL parts. Customers report bad addresses:

- "Crème Brûlée" becomes "cr-me-br-l-e". It should be "creme-brulee".
- "  Hello,  World! " becomes "-hello-world-". There should be no dash at the start or end.
- A title without any letters or digits, such as "!!!", gives an empty address. It should give "untitled".
