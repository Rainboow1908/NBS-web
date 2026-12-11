function load_text(argument0) {
	// load_text(filename)
	// Loads a text file into a string.

	if (file_exists_lib(argument0)) {

	    var file, str

	    file = file_text_open_read(argument0)
	    // HTML5 can report a file as present while the synchronous read still
	    // fails (wrong base path, case-sensitive host, cache eviction). Do not
	    // pass -1 to file_text_eof/readln: that throws "Illegal file handle".
	    if (file == -1) return ""
	    str = ""

	    while (!file_text_eof(file)) {
	        str += file_text_readln(file)
	    }

	    file_text_close(file)

		return str

	} else {

		return 0
	}


}
