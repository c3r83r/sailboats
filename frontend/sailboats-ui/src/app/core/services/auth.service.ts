import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable, catchError, finalize, map, shareReplay, tap, throwError, timer, switchMap } from 'rxjs';
import { environment } from '../../../environments/environment';

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
}

interface AuthResponse {
  accessToken: string;
  expiresIn: number;
  user: AuthUser;
}

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly base = environment.apiBaseUrl;
  private accessToken: string | null = null;
  private readonly userSubject = new BehaviorSubject<AuthUser | null>(null);
  readonly user$ = this.userSubject.asObservable();
  // At most one refresh in flight: refresh tokens rotate, so two parallel
  // calls would race and one of them would be rejected.
  private refreshInFlight: Observable<AuthUser> | null = null;

  constructor(private readonly http: HttpClient) {}

  get token(): string | null {
    return this.accessToken;
  }

  get currentUser(): AuthUser | null {
    return this.userSubject.value;
  }

  register(email: string, password: string, displayName: string): Observable<AuthUser> {
    return this.http
      .post<AuthResponse>(`${this.base}/api/auth/register`, { email, password, displayName }, { withCredentials: true })
      .pipe(map((res) => this.apply(res)));
  }

  login(email: string, password: string): Observable<AuthUser> {
    return this.http
      .post<AuthResponse>(`${this.base}/api/auth/login`, { email, password }, { withCredentials: true })
      .pipe(map((res) => this.apply(res)));
  }

  /** Exchanges the HttpOnly refresh cookie for a fresh access token (auto-login). */
  refresh(): Observable<AuthUser> {
    if (!this.refreshInFlight) {
      this.refreshInFlight = this.postRefresh().pipe(
        // Another tab may have rotated the cookie a moment before our request
        // left; its response already stored the new cookie, so retry once.
        catchError((err: HttpErrorResponse) =>
          err.status === 401 ? timer(300).pipe(switchMap(() => this.postRefresh())) : throwError(() => err),
        ),
        finalize(() => (this.refreshInFlight = null)),
        shareReplay({ bufferSize: 1, refCount: false }),
      );
    }
    return this.refreshInFlight;
  }

  logout(): Observable<void> {
    return this.http.post<void>(`${this.base}/api/auth/logout`, {}, { withCredentials: true }).pipe(
      tap(() => {
        this.accessToken = null;
        this.userSubject.next(null);
      }),
    );
  }

  private postRefresh(): Observable<AuthUser> {
    return this.http
      .post<AuthResponse>(`${this.base}/api/auth/refresh`, {}, { withCredentials: true })
      .pipe(map((res) => this.apply(res)));
  }

  private apply(res: AuthResponse): AuthUser {
    this.accessToken = res.accessToken;
    this.userSubject.next(res.user);
    return res.user;
  }
}
