# Model council

English | [中文](README.zh.md)

Run /council in the existing conversation composer. The result is saved in the conversation and opens there when you return to the session.

- **/council quick &lt;question&gt;** asks models independently and sends their answers to a chair for synthesis.
- **/council deep &lt;question&gt;** adds anonymous review and ranking before synthesis.
- **/council debate &lt;question&gt;** has a red team and a blue team answer and rebut each other before the verdict. One registered model can fill both roles in separate requests.

The default roster starts with the current model and can include one text model from each of two other registered providers. To select specific models, use **/council deep --models provider/model,provider/model -- &lt;question&gt;**. Model selection never changes the conversation's active model.

The council submits only the command question, followed by its own proposals and reviews. Model calls use the application's existing privacy settings and usage ledger. A timed-out provider does not hold up the rest of the council.
