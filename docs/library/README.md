# Maintaining the installed library

Start with a question someone would ask in a conversation. Write one English Markdown article under a subject folder. Give it a `#` title, lead with the decision or result, and show what the reader can ask the agent to check next. For a symptom, explain how to tell two likely causes apart. Keep each answer under 6,000 characters.

Add an entry to that folder’s `catalog.json`. See [the help entry](help/catalog.json). The `id` is the filename without `.md` and must be unique across folders.

- **aliases**: English and Korean terms, including everyday names for the same thing. List a feature name on its own when it identifies the topic. Use a phrase like `app update` when just `app` would be too broad. The search also uses the title and body.
- **sources**: paths from the repository root to the code, tests or canonical guidance that support the answer. An optional `#heading` helps a reviewer find the passage. The check verifies the file; a reviewer checks the claim.
- **controls**: relevant `rubato_control` domains. Ask the agent to inspect the live choices rather than copying a list of settings here.
- **cases**: natural questions in English and Korean. Only the tests use these. A good case describes the problem without repeating the title.

From the repository root:

```sh
node harness/scripts/library.mjs search "어제 드림이 실패한 이유가 뭐야?"
node harness/scripts/library.mjs check
```

The preview includes articles already listed in a catalog. The check fails on missing or unlisted articles, broken source paths, unknown or uncovered control domains and questions that miss their target in the first three results. When a feature changes, search its source path or domain in the catalogs. Read the returned articles against the changed behavior, including new operations within an existing domain. Add a question for any missed case and run the check again.

Desktop staging builds `library.json` from the reviewed articles and stamps it with the bundle’s version and commit. Installed search uses that file. It does not open the source paths.
