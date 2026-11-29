# dsh-agent-inbox

English | [中文](README.zh.md)

## What it does

Review cross-session approvals and workspace Git changes.

## Install

Open it in DeepSeek Harness Community Desktop, where it is built in.

## Config

Use the sidebar entry to review requests and changes. Change notification preferences in plugin settings.

## Security model

Approval decisions and workspace changes are restricted to the local desktop user scope.

## Known limitations

Very large Git outputs are bounded by the Host.

## Agent workbench

The desktop inbox includes Task activity. It follows the local Host, shows recent runs and pending approvals and opens the original session. A paired phone can review a tool name and its complete arguments before allowing or rejecting the current request. The Host binds that review to the device and consumes the decision once. If complete arguments are unavailable, open the original approval UI.

When multiple devices or an IM channel review the same request, the Host accepts one response. Success appears after the SDK records the matching decision. If two pending requests cannot be distinguished, use the original session to answer them. A receipt timeout leaves the response unconfirmed. Check the original session before taking further action.
