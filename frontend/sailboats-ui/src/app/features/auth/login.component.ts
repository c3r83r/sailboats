import { NgIf } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../core/services/auth.service';

/** Login / registration card shown before the player sets sail. */
@Component({
  selector: 'app-login',
  standalone: true,
  imports: [NgIf, FormsModule, RouterLink],
  template: `
<form class="welcome-card" (ngSubmit)="submitAuth()">
  <h2>Ahoj, kapitanie!</h2>
  <p>{{ authMode === 'login' ? 'Zaloguj się, aby wypłynąć na akwen.' : 'Załóż konto, aby wypłynąć na akwen.' }}</p>
  <input
    class="welcome-input"
    type="email"
    name="email"
    [(ngModel)]="email"
    placeholder="Email"
    autocomplete="email"
    autofocus />
  <input
    class="welcome-input"
    type="password"
    name="password"
    [(ngModel)]="password"
    placeholder="Hasło (min. 8 znaków)"
    [attr.autocomplete]="authMode === 'login' ? 'current-password' : 'new-password'" />
  <input
    *ngIf="authMode === 'register'"
    class="welcome-input"
    type="text"
    name="displayName"
    [(ngModel)]="displayName"
    maxlength="40"
    placeholder="Nick (widoczny przy łódce)"
    autocomplete="off" />
  <p class="welcome-error" *ngIf="authError || notice">{{ authError || notice }}</p>
  <button type="submit" class="welcome-btn" [disabled]="authBusy">
    {{ authBusy ? 'Chwila...' : (authMode === 'login' ? 'Zaloguj i wypłyń' : 'Zarejestruj i wypłyń') }}
  </button>
  <button type="button" class="welcome-link" (click)="toggleAuthMode()">
    {{ authMode === 'login' ? 'Nie masz konta? Zarejestruj się' : 'Masz już konto? Zaloguj się' }}
  </button>
  <p class="welcome-legal">
    {{ authMode === 'register' ? 'Zakładając konto akceptujesz' : 'Zobacz' }}
    <a routerLink="/privacy">zasady prywatności</a>.
  </p>
</form>
  `,
  styles: [
    `
.welcome-card h2 {
  margin: 0;
  font-size: 1.5rem;
  letter-spacing: 0.04em;
  color: #8fe3ff;
}

.welcome-card p {
  margin: 0;
  opacity: 0.8;
  font-size: 0.9rem;
}

.welcome-card {
  display: grid;
  gap: 12px;
  width: min(92vw, 380px);
  padding: 28px 26px;
  border-radius: 18px;
  background: rgba(16, 30, 48, 0.96);
  border: 1px solid rgba(143, 227, 255, 0.25);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
  text-align: center;
}

.welcome-input:focus {
  border-color: rgba(143, 227, 255, 0.7);
}

.welcome-input {
  margin-top: 4px;
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid rgba(143, 227, 255, 0.35);
  background: rgba(8, 18, 30, 0.9);
  color: #eaf6ff;
  font-size: 1rem;
  text-align: center;
  outline: none;
}

.welcome-btn:hover:not(:disabled) {
  filter: brightness(1.15);
}

.welcome-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.welcome-btn {
  padding: 11px 16px;
  border-radius: 10px;
  border: 1px solid rgba(143, 227, 255, 0.45);
  background: linear-gradient(90deg, rgba(143, 227, 255, 0.28), rgba(255, 209, 102, 0.28));
  color: #eaf6ff;
  font-weight: 800;
  letter-spacing: 0.04em;
  font-size: 0.95rem;
  cursor: pointer;
  transition: filter 0.15s ease;
}

.welcome-error {
  margin: 2px 0 0;
  color: #ff9a9a;
  font-size: 0.85rem;
}

.welcome-link:hover {
  color: #eaf6ff;
}

.welcome-link {
  background: none;
  border: none;
  color: rgba(143, 227, 255, 0.85);
  font-size: 0.85rem;
  cursor: pointer;
  text-decoration: underline;
}

.welcome-legal a {
  color: rgba(143, 227, 255, 0.85);
}

.welcome-legal {
  font-size: 0.75rem;
}
    `,
  ],
})
export class LoginComponent {
  private readonly auth = inject(AuthService);

  /** Message from the game shell (e.g. "session expired"). */
  @Input() notice = '';
  /** Emitted once the player holds a valid access token. */
  @Output() readonly authenticated = new EventEmitter<void>();

  authMode: 'login' | 'register' = 'login';
  email = '';
  password = '';
  displayName = '';
  authError = '';
  authBusy = false;

  submitAuth(): void {
    const email = this.email.trim();
    const password = this.password;
    this.notice = '';
    if (!email || !password) {
      this.authError = 'Podaj email i hasło.';
      return;
    }
    if (this.authMode === 'register' && password.length < 8) {
      this.authError = 'Hasło musi mieć min. 8 znaków.';
      return;
    }
    if (new TextEncoder().encode(password).length > 72) {
      this.authError = 'Hasło może mieć maks. 72 bajty (ok. 72 znaki bez polskich liter).';
      return;
    }
    this.authBusy = true;
    this.authError = '';
    const request =
      this.authMode === 'login'
        ? this.auth.login(email, password)
        : this.auth.register(email, password, this.displayName.trim() || email.split('@')[0]);
    request.subscribe({
      next: () => {
        this.authBusy = false;
        this.password = '';
        this.authenticated.emit();
      },
      error: (err: HttpErrorResponse) => {
        this.authBusy = false;
        this.authError = authErrorMessage(err?.status);
      },
    });
  }

  toggleAuthMode(): void {
    this.authMode = this.authMode === 'login' ? 'register' : 'login';
    this.authError = '';
  }
}

function authErrorMessage(status: number | undefined): string {
  switch (status) {
    case 401:
      return 'Nieprawidłowy email lub hasło.';
    case 409:
      return 'Konto z tym adresem już istnieje.';
    case 400:
      return 'Sprawdź dane: poprawny email, hasło 8–72 znaki, nick 2–40 znaków.';
    case 429:
      return 'Za dużo prób. Odczekaj chwilę i spróbuj ponownie.';
    default:
      return 'Coś poszło nie tak. Spróbuj ponownie.';
  }
}
