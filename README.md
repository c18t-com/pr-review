# pr-review

Skill de review interactive d'une PR GitHub, dans une page locale.

L'agent lit la PR et prépare un parcours de lecture : les fichiers rangés par groupes logiques, avec pour chacun une explication, un cas d'usage et un schéma animé. Tu relis dans le navigateur, tu coches ce qui est relu, tu notes tes remarques et tu poses tes questions, auxquelles l'agent répond dans la page. Tu peux lancer une review de code : chaque constat est vérifié contre le code avant de t'être montré. À la fin, l'agent reformule ce que tu gardes au format [Conventional Comments](https://conventionalcomments.org/) et suggère un verdict. Rien ne part sur GitHub avant ton clic.

## Prérequis

- `node` 20.11 ou plus, sans aucune dépendance à installer
- `git`
- [`gh`](https://cli.github.com/), connecté (`gh auth login`)

## Installation

Le dépôt est le dossier du skill : `SKILL.md` est à la racine.

Avec Claude Code, cloner dans le dossier des skills :

```sh
git clone https://github.com/c18t-com/pr-review ~/.claude/skills/pr-review
```

Ou cloner ailleurs et lier :

```sh
git clone https://github.com/c18t-com/pr-review
ln -s "$PWD/pr-review" ~/.claude/skills/pr-review
```

Avec un autre outil, donne `SKILL.md` à l'agent : tout passe par `node server.mjs`, sans rien de propre à Claude Code.

## Utilisation

Depuis un clone du dépôt de la PR, dont `origin` pointe sur GitHub :

```
/pr-review 280
```

Sans numéro, c'est la PR de la branche courante. La page s'ouvre sur `http://127.0.0.1:<port>/`.

L'état d'une review (plan, fichiers relus, remarques, brouillon) est gardé dans `~/.local/state/pr-review/<owner>__<repo>__<numéro>/` : relancer le skill reprend où tu en étais.

## Mise à jour

```sh
node ~/.claude/skills/pr-review/server.mjs update
```

Le skill se met à jour par `git pull --ff-only` dans son dossier, et refuse s'il contient des modifications locales. À chaque review, il vérifie si une version plus récente existe et l'agent te le signale ; rien ne se met à jour sans toi.

## Réglages de la review de code

Au premier lancement, la page demande quelles commandes de review, quels modèles et quels niveaux d'effort proposer, puis enregistre le fichier :

- `~/.config/pr-review/config.json` pour soi ;
- `.pr-review.json` à la racine du dépôt pour l'équipe, à committer. Il passe avant le réglage personnel.

```json
{
  "commands": [{ "id": "code-review", "hint": "bugs" }],
  "models": ["opus", "sonnet"],
  "efforts": ["low", "medium", "high"]
}
```

## Ce que fait le serveur, ce que fait l'agent

Le serveur fait tout ce qui se calcule, pour que le résultat ne dépende pas du modèle : diff, repérage des fichiers générés, numéros de ligne à partir du texte d'une ligne, validation du plan, des constats et du brouillon, publication sur GitHub. Il refuse ce qui est incomplet et dit quoi corriger.

L'agent écrit ce qui demande de comprendre le code : le découpage en groupes, les explications, les réponses, la vérification des constats, la reformulation. `SKILL.md` lui dit comment.

Le serveur n'écoute que sur `127.0.0.1` et s'arrête après 30 minutes sans agent à l'écoute. La page n'est servie qu'avec la clé contenue dans le lien que donne l'agent, et l'état d'une review n'est lisible que par ton utilisateur.

## Développement

```sh
node --test test.mjs
```

`ui/hljs.min.js` est [highlight.js](https://highlightjs.org/) 11.11.1, sous licence BSD-3-Clause.
