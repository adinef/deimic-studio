// Uruchom w DEIMIC Configurator przyciskiem testu skryptu. Nie steruje urzadzeniami,
// zapisuje tylko zmienna 900. Na koncu konsoli powinno byc: KONIEC OK
var v1 = 5;
if (v1 > 1 || v1 < 0) {
  printstr("1 lub OK");
}
if (!(v1 == 1)) {
  printstr("2 negacja OK");
}
if (v1 == 5) {
  if (v1 != -100) {
    printstr("3 zagniezdzenie OK");
  } else {
    printstr("3 BLAD");
  }
}
printstr("4 warunek w tekscie: " + (v1 < 10 ? "0" : "") + v1);
printstr("5 polskie znaki: zażółć gęślą jaźń");
set_global_file(900, get_year() * 1000 + get_yday());
printstr("6 zmienna 900:");
printnum(get_global_file(900));
printstr("7 godzina w minutach:");
printnum(get_hr() * 60 + get_min());
if (v1 == 5) {
  printstr("KONIEC OK");
  return;
}
printstr("BLAD: return nie zadzialal");
