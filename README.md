# toasty

Set your Mysa thermostats from the terminal. toasty lists your thermostats and changes their heat setpoint through the official [Mysa Consumer API](https://consumer-api.mysa.cloud/v1/reference).

## Heads-up

I didn't write this code, and I haven't reviewed it. It was written entirely by an AI coding agent, to solve one very specific problem in my own setup. It works for me, but that's the only guarantee I can give, so read it before you run it.

I'm sharing it because it might be useful to someone else, and putting useful things online is still something I care about.

Since it's built around my own needs, I may not merge pull requests, especially ones that take it in a different direction. Suggestions and issues are still welcome: if something is broken or there's a better way to do it, I'd like to know. And if you need it to work differently, fork it and make it yours.

## Requirements

- macOS, since toasty keeps its sign-in in your login keychain.
- Node.js.
- A Mysa account, and a client registered for it on the [Mysa developer portal](https://developers.mysa.cloud).

## Register a client

1. Accept the agreement and sign in on the [Mysa developer portal](https://developers.mysa.cloud).
2. Create an app with these settings:
    - Name: anything without "Mysa" in it, which Mysa doesn't allow.
    - Publisher: your name.
    - Redirect URI: `http://127.0.0.1:8765/callback`
    - Scopes: `consumer-api/devices.read` and `consumer-api/devices.control`
3. Keep its client ID for the sign-in.

## Install

```sh
brew trust --formula fharper/tap/toasty
brew install fharper/tap/toasty
```

Homebrew installs Node.js with it. To install toasty from source instead, clone this repository, then run this from its folder:

```sh
npm install --global .
```

## Sign in

```sh
toasty login
```

The first time, toasty asks for your client ID. It then opens the Mysa sign-in in your browser. Once you approve it, toasty saves the client ID and the sign-in in your login keychain, under the service name `toasty`. Mysa asks you to sign in again every 30 days.

## Use it

List your thermostats, with the current temperature, the mode and the heat setpoint:

```sh
toasty
```

Set the heat setpoint of a thermostat, in °C:

```sh
toasty set 21.5 office
```

- The name ignores case and accents, and part of it is enough when it matches only one thermostat. With a single thermostat, you can leave it out.
- The temperature takes a dot or a comma. It has to be a value the thermostat accepts; if it isn't, toasty gives you the range.

Show the commands:

```sh
toasty help
```

Show the version:

```sh
toasty --version
```

## Trademarks

Mysa, the Mysa logo, and the Mysa app icon are trademarks of Empowered Homes Inc., used with permission. toasty is not made, endorsed, or certified by Mysa.
