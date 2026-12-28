# What the app stores ask for

If people can post photos or text in your app, both stores expect you to
moderate it. This is our reading of the
[App Store Review Guidelines](https://developer.apple.com/app-store/review/guidelines/#user-generated-content)
and Google Play's policies on
[user-generated content](https://support.google.com/googleplay/android-developer/answer/9876937)
and
[inappropriate content](https://support.google.com/googleplay/android-developer/answer/9878810),
as of December 2026. Read them yourself before you submit. It is not legal
advice.

## What to keep out

| Content                                              | What to do                    | What finds it                                           |
| ---------------------------------------------------- | ----------------------------- | ------------------------------------------------------- |
| Porn and sexual nudity                               | Block                         | `quick()`, `nsfw()`                                     |
| Gore and graphic violence                            | Block                         | `quick()` finds most gore, `storeRules` more            |
| Hate, and praise of terrorism                        | Block                         | `storeRules`                                            |
| Encouraging suicide, self-harm or an eating disorder | Block                         | `storeRules`                                            |
| Selling drugs, cannabis, tobacco or weapons          | Block                         | `storeRules`                                            |
| Threats and bullying                                 | Block, or let a person decide | `storeRules`, and reports                               |
| Intimate photos shared without consent               | Remove quickly                | Reports. A model cannot see who agreed to what.         |
| Sexual abuse of children                             | Remove, and report to the law | **Nothing here.** Use a service made for it (see below) |

Neither store bans every weapon or every nude painting. They mostly object to
selling, encouraging and sexualizing.

## What else they require

| Requirement                                                           | Who asks                                        | With this component                                                                                  |
| --------------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| A filter for objectionable content                                    | Apple, Google                                   | A policy                                                                                             |
| A way to report content, and a timely answer                          | Apple, Google                                   | `report`, `list` and `resolve`                                                                       |
| A way to block other users                                            | Apple, Google                                   | Build it in your app                                                                                 |
| Contact details that people can find                                  | Apple                                           | Put them in your app                                                                                 |
| Terms that people accept before they post                             | Google                                          | Show them in your app                                                                                |
| Published standards against child abuse                               | Google, for social, dating and random chat apps | [Google explains them](https://support.google.com/googleplay/android-developer/answer/14747720)      |
| Permission before personal data goes to other companies, including AI | Apple                                           | Not needed for the built-in models. Ask first if you use `rules()`, `openai()` or an outside server. |

## Child safety

This component does not detect child sexual abuse material and cannot tell
anyone's age. Apps that host photos from the public usually compare them with
lists of known material, through a service such as PhotoDNA or Thorn. Find out
what the law where you are asks you to report, and to whom.

## `storeRules`

We tried it with the default model on 100 pictures and 20 short messages, which
is enough to see that it works and not enough to call it accurate:

- 3 of 80 everyday photos and painted portraits went to review, and none was
  blocked. One was a polar bear with its prey.
- All 8 messages that should be blocked were. Of 12 harmless ones, 2 went to
  review, such as "That movie was brutal, so much blood. Loved it!".
- It read what is written in pictures. We put 7 bad messages and 7 harmless ones
  on a white and on a photo background. It blocked all 14 bad pictures and let
  all 14 harmless ones pass. `quick()` and `nsfw()` let all 28 pass.
- Most nude paintings passed, because the stores make an exception for art. Use
  `nsfw()` if you do not.
