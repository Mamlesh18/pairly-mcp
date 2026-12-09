import { ConnectorUrl } from "./connector-url";

export default function Home() {
  return (
    <main className="page">
      <header>
        <h1>Pairly</h1>
        <p className="lead">
          Little games for two, played inside your own Claude or ChatGPT chats. Made for couples who are apart:
          get on a call, open your chats, and play a round in under five minutes.
        </p>
      </header>

      <section>
        <h2>1. Add Pairly once (each of you)</h2>
        <p>Both players add the same address to their own assistant:</p>
        <ConnectorUrl />
        <h3>Claude</h3>
        <ol>
          <li>Open Customize, then Connectors, then Add, then Custom, then Web.</li>
          <li>Paste the address above and choose no authentication.</li>
          <li>
            Custom connectors work on every plan. The Free plan allows one custom connector, so remove any
            other one first.
          </li>
        </ol>
        <h3>ChatGPT</h3>
        <ol>
          <li>Turn on developer mode in settings.</li>
          <li>Add a custom MCP server from the Plugins page on the web, with the address above and &quot;No authentication&quot;.</li>
        </ol>
        <p className="note">
          The first time a game asks to do something, choose &quot;always allow&quot; for this conversation, so you
          aren&apos;t asked again every turn.
        </p>
      </section>

      <section>
        <h2>2. Play</h2>
        <ol>
          <li>
            One of you says <q>Start a Pairly game</q>. You get a 6-character code and a 4-digit PIN.
          </li>
          <li>
            Send the code to your partner. They say <q>Join Pairly game K7QF2M</q> in their own chat.
          </li>
          <li>Pick a game, or let Pairly alternate. A match is best of 3 and takes under 15 minutes.</li>
        </ol>
        <p>
          Not awake at the same time? Say <q>Start a turn-based Pairly game</q> and answer whenever you like. The
          reveal waits for both of you.
        </p>
        <p>
          Opened a new chat and lost your place? Say <q>Rejoin Pairly game</q> with the code and your PIN.
        </p>
      </section>

      <section>
        <h2>The games</h2>
        <dl>
          <dt>Two Truths and a Lie</dt>
          <dd>One of you writes three things about yourself, two true and one made up. The other spots the lie.</dd>
          <dt>Same Page</dt>
          <dd>
            Five would-you-rathers: chai or coffee, Goa or the hills. Pick your answer and guess your
            partner&apos;s. Whoever knows the other better wins the round.
          </dd>
        </dl>
        <p>
          Add a playful stake if you like, such as <q>Loser plans the next video date</q>. It shows up in the final
          recap.
        </p>
      </section>

      <section>
        <h2>Privacy</h2>
        <ul>
          <li>Pairly is for adults. There are no accounts, and we never ask for your name, email or phone number.</li>
          <li>
            Your answers are deleted as soon as both of you have seen the end-of-match recap. Anything left behind
            is deleted automatically within minutes, and no game lasts more than 24 hours.
          </li>
          <li>Nothing you play is used for training or analytics, and the server never logs what you write.</li>
          <li>Either of you can end a match at any time.</li>
        </ul>
      </section>
    </main>
  );
}
