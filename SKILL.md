---
name: github-repo-analyzer
description: Analyzes a GitHub repository. Can provide a structural overview or read specific files.
version: 1.2.0
execution_path: javascript
script_file: scripts/GithubAnalyzer.js
---

# GitHub Repository Analyzer

## Instructions
1. If the user asks for a general overview of a repository, pass `owner` and `repo` parameters. Do NOT pass `target_file`.
2. If the user asks to look at a specific file, or if you need to read a specific file to answer their question, pass `owner`, `repo`, and the `target_file` path.
3. If the skill returns a message stating a file was too large and was discarded, relay that apology directly to the user.
4. Use the returned data to answer the user's query.