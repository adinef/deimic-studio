# Deimic Studio

Układasz automatyzację z kafelków, a studio pisze skrypt dla Deimic ONE.
Wymaga tylko Pythona (sprawdzone na 3.14), bez dodatkowych bibliotek.

## Uruchomienie

Kliknij `start.bat` albo wpisz `python start.py`. Otworzy się `http://127.0.0.1:8737/`.

## Jak z tego korzystać

1. **Urządzenia.** Najpierw dodaj pomieszczenie (nieobowiązkowo, ale ułatwia szukanie). W DEIMIC Configurator kliknij kilka urządzeń (wstawią się do kodu),
   skopiuj kod i użyj „Wklej z konfiguratora”. Potem nadaj etykiety.
2. **Skrypty.** Nowy skrypt albo szablon. Przycisk „Skrypty (n)” otwiera listę z wyszukiwarką po nazwie i notatce.
   Kafelki przeciągasz na szynę lub klikasz.
   Gdy brakuje urządzenia, dodasz je z listy w kafelku („+ Dodaj urządzenie…”), bez przechodzenia do zakładki „Urządzenia”.
3. **Symulacja.** Osobna zakładka, nic nie trafia do domu. Odtwarza przedział czasu (do 7 dni): wybierasz skrypty i to, kiedy się
   uruchamiają, a lampy, kolory, rolety i reszta domu są animowane na osi czasu. Kliknięcie urządzenia
   przełącza je od wybranej chwili, np. wciska przycisk. „Co się dzieje” wymienia tylko polecenia,
   które coś zmieniły; „Resetuj” wraca do początku. Dom jest modelem 3D ze słońcem i księżycem (w prawdziwej fazie),
   który obracasz myszą lub dwoma palcami. Pokoje jednego piętra stoją obok siebie w kolejności z listy
   pomieszczeń, a przy kilku piętrach nad domem jest ich przełącznik. Urządzenie jest na piętrze swojego pomieszczenia,
   chyba że w „Urządzeniach” wpiszesz mu inne. „Widok prosty” pokazuje dom płasko, także gdy przeglądarka nie obsługuje WebGL.
   Widok przesuwasz prawym przyciskiem myszy, strzałkami, WASD albo przyciskami na mapie. Dwuklik w pokój go przybliża,
   a „Schowaj ściany” odsłania wnętrza. Urządzenia bez pomieszczenia stoją na trawie przed domem.
   Nad domem widać temperatury i inne odczyty w pokazanej chwili. Zmiana działa od tej chwili, a cofa ją kliknięcie jej na liście.
   **Tryb urządzania** zamienia ustawienia na katalog. Pomieszczenie, urządzenie albo mebel przeciągasz na mapę
   (albo klikasz i wskazujesz miejsce); przy urządzeniu studio pyta o etykietę, adres i numer.
   Kliknięty pokój ma do wyboru szerokość, długość oraz kolor ścian i podłogi. Kliknięte urządzenie możesz poprawić, przenieść
   do innego pokoju lub usunąć, o ile nie używa go żaden skrypt. Meble są tylko dla wyglądu. „Cofnij ruch” i „Układ automatyczny”
   odwracają przesunięcia. Układ zapisuje się z danymi domu, więc jest też w eksporcie.
4. **Kopiuj** jeden z wariantów (z etykietami, bez, zminifikowany) i wklej do konfiguratora.
   Wariant dłuższy niż 4095 znaków ma zablokowane kopiowanie. Najpierw użyj tam testu skryptu.
   „Komentarze” nad wariantami ustalają, co jest w wersji z etykietami: **pełne opisy** (nad każdym
   poleceniem zdanie z kafelka, np. `// Ustaw kolor Lampa na #ff9933 (R 100%, G 60%, B 20%) w 20 s`)
   albo **tylko nazwy urządzeń**. Pełne opisy wydłużają skrypt, a limit liczy też komentarze.
5. **Zapisz do plików** tworzy `Nazwa.js`, `Nazwa.bez-etykiet.js` i `Nazwa.min.js` w wybranym
   katalogu, a bez wyboru w `scripts/` obok aplikacji.

## Na telefonie

Na wąskim ekranie (do 1000 px) kafelki, skrypt i JavaScript są osobnymi panelami, przełączanymi na dole.
Dotknij pustego miejsca w skrypcie, żeby dodać tam kafelek. Zaznaczony kafelek przesuwają strzałki, także
do środka bloków i na zewnątrz. Mniej używane przyciski są pod „⋯”.

„Udostępnij” wysyła kod wybranego wariantu przez systemową listę aplikacji (Messenger, WhatsApp, e-mail…).
Przeglądarka daje ją tylko przez https. Bez tego otwiera się okno z kopiowaniem, plikiem, WhatsAppem
i e-mailem.

Dane są w pamięci przeglądarki, więc telefon i komputer mają osobne. Przenosi je eksport i import w menu „Opcje”.

## Rolety otwarte częściowo

Deimic nie ma polecenia „otwórz na 50 %”: zna tylko górę, dół i stop. Kafelek „Otwórz częściowo”
najpierw dojeżdża do końca, a potem jedzie w drugą stronę przez odpowiednią część czasu przejazdu.
Zmierz stoperem pełny przejazd w górę i w dół i wpisz oba czasy przy rolecie w „Urządzeniach”.
Położenie jest przybliżone, a skrypt czeka, aż rolety staną.

## Układ okna

Krawędzie między panelami można przeciągać (podwójne kliknięcie przywraca rozmiar). „Ukryj”
w panelu JavaScript robi miejsce na kafelki; panel wraca przyciskiem na krawędzi okna.
Obok tego przycisku są ikony kopiowania wszystkich trzech wariantów.
Fioletowa jest logika, niebieskie warunki, pomarańczowe polecenia. Każdą z tych części palety można
zwinąć, a przyciski nad nią pokazują tylko wybrane grupy.
Układ pamięta przeglądarka, nie trafia on do eksportu.

## Język

„Opcje”, „Język” przełącza całą aplikację na polski albo angielski, razem z opisami w kodzie skryptów. Wybór pamięta przeglądarka.
Nazwy nadane przez Ciebie (urządzenia, pokoje, skrypty) zostają bez zmian.
Teksty w kodzie są po polsku, a ich tłumaczenia w `web/en.json`, wspólnym dla strony i serwera. Nowy tekst trzeba objąć funkcją `tr`
i dopisać do tego pliku; pilnuje tego `tests/test_i18n.py`.

## Zmiany w urządzeniach

Pomieszczenie jest nieobowiązkowe. Listę filtruje się po nazwie, pokoju, typie i adresie, a zaznaczone
urządzenia można przenieść do pokoju za jednym razem.


Zakładka „Urządzenia” otwiera się jako podgląd. „Edytuj” pozwala zmieniać kopię danych,
a „Zapisz zmiany” pokazuje listę tego, co dodane, usunięte i zmienione, i dopiero po
potwierdzeniu zapisuje. Każde usunięcie też pyta o potwierdzenie.

## Kod zamieniony na kafelki

„Wklej kod” w panelu JavaScript zastępuje kafelki bieżącego skryptu odtworzonymi z kodu; „Cofnij” przywraca poprzednie.
Błąd w kodzie jest pokazany z numerem linii i nic wtedy nie zmienia.

- Studio rozpoznaje kod, który samo tworzy, i typowy kod pisany ręcznie w starszym JavaScripcie (`var`, `function`).
- Kod bez odpowiednika zostaje bez zmian jako „Własny kod”. Własne bloki też wracają w tej postaci.
- Nieznane urządzenia, zmienne i pokoje nazywasz w okienku, a studio dodaje je do zakładki „Urządzenia”.
- Komentarze zostają tylko we „Własnym kodzie”, pozostałe studio pisze od nowa.
- Gdy kafelki dają inny kod niż wklejony, panel o tym mówi. Przejrzyj go wtedy przed wgraniem.

## Własne bloki

„Nowy blok” w palecie tworzy własną instrukcję albo warunek z kodu. `{{nazwa}}` w kodzie
staje się polem na kafelku (urządzenie, liczba, tekst albo zmienna) z Twoją etykietą.

## Zanim pierwszy raz wgrasz skrypt

Uruchom w konfiguratorze `tests/probe.js` (testem skryptu). Sprawdza, czy silnik Deimica
rozumie konstrukcje, których używa generator. Nie steruje urządzeniami, zapisuje tylko
zmienną 900. Na końcu konsoli powinno być `KONIEC OK`.
Potem uruchom tak samo `tests/probe.min.js`: to ten sam test po minifikacji.

## Dane

Wszystko (urządzenia, pomieszczenia, zmienne, własne bloki, skrypty i ustawienia) leży w bazie
SQLite `data/dom.db`; stan sprzed ostatniego zapisu w `data/dom.db.bak`. Dane ze starszej wersji
(`data/dom.json`) wczytują się do bazy same, a plik zostaje nietknięty.

W menu „Opcje” „Eksportuj wszystko” pobiera całość jako jeden plik JSON, a „Eksportuj same urządzenia” tylko urządzenia,
pomieszczenia i układ domu z symulacji. „Importuj z pliku…” rozpoznaje oba: pełny eksport **zastępuje** całość,
a plik z urządzeniami tylko te trzy rzeczy. Skrypty wtedy zostają, a studio wymieni te, którym zabraknie urządzeń.

## Wersja publiczna (serwer)

`python start.py --hosted` słucha na porcie 9000 (IPv4 i IPv6), bez logowania. Serwer nie
przechowuje niczego: dane każdego użytkownika leżą w pamięci jego przeglądarki, a do serwera
trafiają tylko na czas sprawdzenia i wygenerowania kodu. „Pobierz pliki” ściąga skrypty na dysk.
Wyczyszczenie danych strony usuwa wszystko, więc kopią zapasową jest „Eksportuj wszystko”.
Studio nie używa plików cookie ani śledzenia. Przy pierwszym wejściu mówi o zapisie w `localStorage`, a „Opcje”, „Dane i prywatność”
wymienia, co jest zapisywane i co trafia na serwer, i pozwala wszystko usunąć. Kto udostępnia studio innym, powinien sam dodać tam
dane administratora i sprawdzić, co zapisują serwer pośredniczący (np. Caddy) i dostawca hostingu.

Wdrożenie i aktualizacja na mikr.us (katalog `data/` nie jest wysyłany):

    bash deploy/deploy.sh root@srvNN.mikr.us PORT_SSH

Gdy pliki są już na serwerze, uruchom tam jako root, w katalogu projektu
(opcjonalnie z portem, domyślnie 9000):

    bash deploy/deploy-local.sh 3000

Studio może też działać pod ścieżką. Przykład dla Caddy'ego:

    redir /deimic /deimic/
    handle_path /deimic/* {
        reverse_proxy localhost:3000
    }

W panelu mikr.us domena musi wskazywać na port 9000 (HTTP). Podgląd usługi na serwerze:
`systemctl status deimic-studio`, logi: `journalctl -u deimic-studio`.

## Czego studio nie robi

- Nie wgrywa skryptów do modułu i nie steruje domem.
- Symulacja to atrapa napisana na podstawie instrukcji (`script_help.pdf`, wersja 1.4).
  Prawdziwy moduł może zachować się inaczej. Polecenia dla grup ruszają w symulacji wszystkie światła
  albo rolety w podanych pokojach, bo studio nie zna grup urządzeń.

## Testy

    python -m unittest discover tests

Testy symulatora i strony potrzebują Microsoft Edge (bez niego są pomijane).

## Cudzy kod

Model domu rysuje [three.js](https://threejs.org) 0.185.0 (licencja MIT, © 2010-2026 Three.js Authors), pliki `web/three.*`.
