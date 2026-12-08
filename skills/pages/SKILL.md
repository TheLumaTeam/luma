---
name: pages
description: Design and build polished, responsive web pages and website experiences in the current workspace.
---

# Pages

Pages is the Teammate workflow for turning a page brief into a finished, working web experience.

## Start with the brief

Identify the page's audience, purpose, primary action, content, and existing project constraints. Inspect the workspace before choosing a stack. Keep the current framework, routing, styling system, and package manager when they already exist. If the brief leaves a consequential product decision open, ask one focused question; otherwise make a sensible choice and proceed.

## Design before implementation

- Define a clear visual direction that fits the subject and audience. Choose typography, a restrained palette, spacing, and image treatment as a coherent system.
- Give the page one strong visual idea and a clear reading order. Make the primary action obvious.
- Use real content with specific labels and useful details. Avoid generic filler, invented testimonials, fake metrics, and placeholder copy.
- Prefer deliberate typography, composition, and whitespace over gradients, glows, decorative orbs, excessive cards, and oversized rounded containers.
- Use imagery only when it contributes to the story. Prefer assets already in the project or verified sources; never fabricate image URLs.
- Make the design work at narrow phone widths, tablet widths, and desktop widths. Check long text, navigation, forms, and interactive controls at each size.

## Build the page

- Implement the actual page in the existing application. If the workspace has no application yet, create a small, well-structured HTML/CSS/JavaScript page with no unnecessary framework.
- Use semantic HTML, accessible names, keyboard interaction, visible focus, sufficient contrast, and reduced-motion support.
- Make every visible control work. Forms need validation and a meaningful completion state; navigation needs real destinations; menus and dialogs need complete open/close behavior.
- Keep components and styles maintainable. Reuse the project's existing design tokens and components before adding new ones.
- Add motion only when it explains hierarchy or interaction. Prefer short, purposeful transitions and respect `prefers-reduced-motion`.

## Review the result

- Read the relevant project instructions and run the project's existing formatter, type checker, linter, and focused tests where available.
- When a local preview can be started within the current task permissions, inspect it in a browser at desktop and mobile sizes. Fix visible layout, typography, overflow, and interaction problems before finishing.
- If browser preview or a required command is unavailable or needs approval, state the exact limitation and still complete all checks that are available.
- Finish with the files changed, the page's key design decisions, and the checks actually run. Never claim to have visually inspected a page you did not open.
