import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

// Plain-language privacy notice (RODO/GDPR art. 13). Keep it in sync with what
// the services actually store: see backend/auth-service (users, refresh_tokens).
@Component({
  selector: 'app-privacy',
  standalone: true,
  imports: [RouterLink],
  template: `
    <main class="privacy">
      <a routerLink="/" class="back">← Wróć do gry</a>
      <h1>Zasady prywatności</h1>
      <p class="lead">
        Sailboats to niekomercyjny projekt portfolio. Zbieramy tylko dane potrzebne do działania konta i gry.
      </p>

      <h2>Administrator danych</h2>
      <p>
        Administratorem danych jest autor projektu. Kontakt w sprawach danych osobowych: przez
        <a href="https://github.com/c3r83r/sailboats" target="_blank" rel="noopener noreferrer">repozytorium projektu</a>.
      </p>

      <h2>Jakie dane przetwarzamy</h2>
      <ul>
        <li><b>Adres email</b> — login do konta.</li>
        <li><b>Hasło</b> — przechowujemy wyłącznie jego skrót (BCrypt), nigdy samo hasło.</li>
        <li><b>Nick</b> — widoczny dla innych graczy przy Twojej łódce.</li>
        <li><b>Daty</b> utworzenia konta i ostatniej aktywności — do publicznego licznika aktywnych graczy (tylko liczby, bez danych osobowych).</li>
        <li><b>Token sesji</b> w ciasteczku <code>refresh_token</code> (HttpOnly) — utrzymuje zalogowanie; to ciasteczko niezbędne, nie służy do śledzenia.</li>
        <li><b>Adres IP</b> — używany chwilowo w pamięci serwera do ochrony przed nadużyciami (limity logowań); nie zapisujemy go w bazie.</li>
      </ul>

      <h2>Cel i podstawa</h2>
      <p>
        Dane przetwarzamy, aby świadczyć usługę gry, o którą prosisz zakładając konto (art. 6 ust. 1 lit. b RODO),
        oraz w uzasadnionym interesie ochrony serwisu przed nadużyciami (art. 6 ust. 1 lit. f RODO).
      </p>

      <h2>Jak długo</h2>
      <p>
        Dane konta przechowujemy do czasu jego usunięcia. Tokeny sesji wygasają po 30 dniach i są automatycznie usuwane.
        Kopie zapasowe bazy są przechowywane do 14 dni.
      </p>

      <h2>Komu przekazujemy</h2>
      <p>
        Nikomu. Serwis działa na wynajętym serwerze VPS w Polsce; nie używamy zewnętrznych narzędzi analitycznych,
        reklam ani czcionek ładowanych z serwerów stron trzecich.
      </p>

      <h2>Twoje prawa</h2>
      <p>
        Masz prawo dostępu do swoich danych, ich sprostowania, usunięcia, ograniczenia przetwarzania, przeniesienia
        oraz wniesienia sprzeciwu, a także skargi do Prezesa UODO. Aby usunąć konto, skontaktuj się z administratorem.
      </p>
    </main>
  `,
  styles: [
    `
      .privacy {
        max-width: 760px;
        margin: 0 auto;
        padding: 32px 20px 64px;
        line-height: 1.6;
      }
      .back {
        color: #8fe3ff;
        text-decoration: none;
        font-weight: 700;
      }
      h1 {
        margin: 18px 0 6px;
      }
      h2 {
        margin: 26px 0 6px;
        font-size: 1.15rem;
        color: #8fe3ff;
      }
      .lead {
        opacity: 0.85;
      }
      a {
        color: #8fe3ff;
      }
      code {
        background: rgba(8, 18, 30, 0.6);
        padding: 1px 5px;
        border-radius: 4px;
      }
    `,
  ],
})
export class PrivacyComponent {}
